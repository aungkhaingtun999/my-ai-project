"""Single-tenant LAN POS host. Python standard library only."""
import base64, hashlib, hmac, http.server, json, os, secrets, sys, time, uuid
from pathlib import Path
from urllib.parse import urlparse
from storage import Storage
BASE=Path(__file__).parent
MAX_INPUT=64000
def fail(status,message): raise HttpError(status,message)
class HttpError(Exception):
    def __init__(self,status,message): self.status=status;super().__init__(message)
def pin_hash(secret):
    salt=secrets.token_bytes(16)
    return salt.hex()+':'+hashlib.pbkdf2_hmac('sha256',secret.encode(),salt,250000).hex()
def check_pin(secret,record):
    try:
        salt,digest=record.split(':')
        return hmac.compare_digest(hashlib.pbkdf2_hmac('sha256',secret.encode(),bytes.fromhex(salt),250000).hex(),digest)
    except Exception:return False
def issue(claims,key):
    raw=json.dumps({**claims,'exp':int(time.time())+8*3600},sort_keys=True,separators=(',',':')).encode()
    data=base64.urlsafe_b64encode(raw).decode().rstrip('=')
    signature=hmac.new(key.encode(),data.encode(),'sha256').hexdigest()
    return data+'.'+signature
def verify(token,key):
    try:
        data,sign=token.split('.')
        if not hmac.compare_digest(hmac.new(key.encode(),data.encode(),'sha256').hexdigest(),sign):raise ValueError()
        claims=json.loads(base64.urlsafe_b64decode(data+'='*(-len(data)%4)))
        if claims['exp']<time.time():raise ValueError()
        return claims
    except Exception:fail(401,'Invalid/expired authentication token')
def digest(kind,body,actor,device):
    obj={'kind':kind,'actor':actor,'device':device,'body':body}
    return hashlib.sha256(json.dumps(obj,sort_keys=True,separators=(',',':')).encode()).hexdigest()
def valid_uuid(value):
    try:return str(uuid.UUID(value))==value.lower()
    except Exception:return False
def write_once(db,tenant,actor,device,kind,body,handler):
    key=body.get('client_txn_uuid')
    if not isinstance(key,str) or not valid_uuid(key):fail(422,'client_txn_uuid must be UUID')
    fingerprint=digest(kind,body,actor,device)
    with db.write() as c:
        previous=c.execute('SELECT request_hash,response_json FROM committed_requests WHERE tenant_id=? AND client_txn_uuid=?',(tenant,key)).fetchone()
        if previous:
            if previous['request_hash']!=fingerprint:fail(409,'Idempotency key reused with different payload/actor/device')
            return json.loads(previous['response_json'])
        result=handler(c)
        c.execute('INSERT INTO committed_requests(tenant_id,client_txn_uuid,request_hash,kind,actor_user_id,device_id,response_json) VALUES(?,?,?,?,?,?,?)',(tenant,key,fingerprint,kind,actor,device,json.dumps(result,separators=(',',':'))))
        c.execute('INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,strftime("%Y-%m-%dT%H:%M:%fZ","now"))',(tenant,str(uuid.uuid4()),kind,actor,device,key,json.dumps({'result_id':result.get('sale_id'),'txn':key})))
        return result
def checkout(db,tenant,actor,device,body):
    def commit(c):
        items=body.get('items');payments=body.get('payments');discount=body.get('discount_ks',0)
        if not isinstance(items,list) or not 1<=len(items)<=100 or not isinstance(payments,list) or not 1<=len(payments)<=3:fail(422,'Invalid items/payments')
        if not isinstance(discount,int) or isinstance(discount,bool) or discount<0:fail(422,'Invalid discount')
        ordered={}
        for row in items:
            if not isinstance(row,dict) or set(row)!={'item_id','qty'} or not isinstance(row['item_id'],str) or not isinstance(row['qty'],int) or isinstance(row['qty'],bool) or not 1<=row['qty']<=100:fail(422,'Invalid item')
            ordered[row['item_id']]=ordered.get(row['item_id'],0)+row['qty']
        subtotal=0;lines=[]
        for item,qty in sorted(ordered.items()):
            m=c.execute('SELECT name,price_ks FROM menu_items WHERE tenant_id=? AND id=? AND active=1',(tenant,item)).fetchone()
            if not m:fail(422,'Menu item unavailable: '+item)
            if qty>100:fail(422,'Quantity over limit')
            subtotal+=m['price_ks']*qty;lines.append((item,qty,m['name'],m['price_ks']))
        total=subtotal-discount
        if total<0 or total>2**53-1:fail(422,'Invalid order total')
        breakdown=[]
        for p in payments:
            if not isinstance(p,dict) or set(p)!={'method','amount_ks'} or p['method'] not in ('cash','card','mobile') or type(p['amount_ks']) is not int or p['amount_ks']<0:fail(422,'Invalid payment')
            breakdown.append((p['method'],p['amount_ks']))
        if sum(v for _,v in breakdown)!=total:fail(422,'Payment does not reconcile with total')
        for item,qty,_,_ in lines:
            changed=c.execute('UPDATE inventory SET qty=qty-? WHERE tenant_id=? AND item_id=? AND qty>=?',(qty,tenant,item,qty)).rowcount
            if changed!=1:fail(409,'Insufficient stock: '+item)
        inv=c.execute('UPDATE invoice_counters SET next_number=next_number+1 WHERE tenant_id=? RETURNING next_number-1',(tenant,)).fetchone()
        if not inv:fail(500,'Invoice counter not initialized')
        number=inv[0];sale_id=str(uuid.uuid4());client_key=body['client_txn_uuid']
        c.execute('INSERT INTO sales(tenant_id,id,invoice_number,client_txn_uuid,actor_user_id,device_id,subtotal_ks,discount_ks,total_ks) VALUES(?,?,?,?,?,?,?,?,?)',(tenant,sale_id,number,client_key,actor,device,subtotal,discount,total))
        for item,qty,name,price in lines:
            c.execute('INSERT INTO sale_lines VALUES(?,?,?,?,?,?,?,?)',(tenant,str(uuid.uuid4()),sale_id,item,name,price,qty,price*qty))
            c.execute('INSERT INTO stock_movements(tenant_id,id,item_id,sale_id,delta_qty,reason,actor_user_id,device_id,client_txn_uuid) VALUES(?,?,?,?,?,?,?,?,?)',(tenant,str(uuid.uuid4()),item,sale_id,-qty,'sale',actor,device,client_key))
        for method,amount in breakdown:c.execute('INSERT INTO payments VALUES(?,?,?,?,?)',(tenant,str(uuid.uuid4()),sale_id,method,amount))
        return {'sale_id':sale_id,'invoice_number':number,'total_ks':total,'client_txn_uuid':client_key,'status':'committed'}
    return write_once(db,tenant,actor,device,'sale.checkout',body,commit)
def restock(db,tenant,actor,device,body):
    def commit(c):
        item=body.get('item_id');qty=body.get('qty')
        if not isinstance(item,str) or type(qty) is not int or not 1<=qty<=100000:fail(422,'Invalid restock')
        change=c.execute('UPDATE inventory SET qty=qty+? WHERE tenant_id=? AND item_id=?',(qty,tenant,item)).rowcount
        if not change:fail(404,'Inventory item missing')
        c.execute('INSERT INTO stock_movements(tenant_id,id,item_id,delta_qty,reason,actor_user_id,device_id,client_txn_uuid) VALUES(?,?,?,?,?,?,?,?)',(tenant,str(uuid.uuid4()),item,qty,'restock',actor,device,body['client_txn_uuid']))
        return {'item_id':item,'added':qty,'status':'committed'}
    return write_once(db,tenant,actor,device,'stock.restock',body,commit)
class App(http.server.BaseHTTPRequestHandler):
    db=None;secret=None;tenant=None
    def log_message(self,fmt,*args):pass
    def send_json(self,status,obj):
        raw=json.dumps(obj).encode();self.send_response(status);self.send_header('Content-Type','application/json; charset=utf-8');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
    def body(self):
        try:
            size=int(self.headers.get('Content-Length','0'))
            if not 0<size<=MAX_INPUT:fail(413,'Invalid request size')
            obj=json.loads(self.rfile.read(size))
            if not isinstance(obj,dict):fail(422,'JSON object expected')
            return obj
        except (ValueError,json.JSONDecodeError):fail(400,'Malformed JSON')
    def identity(self):
        bearer=self.headers.get('Authorization','')
        if not bearer.startswith('Bearer '):fail(401,'Token required')
        claims=verify(bearer[7:],self.secret)
        if claims['tenant']!=self.tenant:fail(403,'Invalid tenant')
        if not self.db.read('SELECT 1 FROM staff WHERE tenant_id=? AND id=? AND active=1',(self.tenant,claims['actor'])):fail(403,'Staff disabled')
        if not self.db.read('SELECT 1 FROM devices WHERE tenant_id=? AND id=? AND active=1',(self.tenant,claims['device'])):fail(403,'Device disabled')
        return claims
    def handle_call(self):
        try:
            path=urlparse(self.path).path
            if self.command=='GET' and path in ('/','/client.js'):
                file=BASE.parent/'client'/('index.html' if path=='/' else 'client.js')
                text=file.read_bytes();self.send_response(200);self.send_header('Content-Type','text/html; charset=utf-8' if path=='/' else 'text/javascript; charset=utf-8');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(text)));self.end_headers();self.wfile.write(text);return
            if self.command=='GET' and path=='/health':return self.send_json(200,{'ok':True})
            if self.command=='POST' and path=='/api/login':
                b=self.body();actor=b.get('actor_user_id');device=b.get('device_id');pin=b.get('pin');device_key=b.get('device_key')
                if not all(isinstance(x,str) for x in (actor,device,pin,device_key)):fail(401,'Invalid login')
                s=self.db.read('SELECT pin_hash,role FROM staff WHERE tenant_id=? AND id=? AND active=1',(self.tenant,actor))
                d=self.db.read('SELECT secret_hash FROM device_secrets WHERE tenant_id=? AND device_id=?',(self.tenant,device))
                if not s or not d or not check_pin(pin,s[0]['pin_hash']) or not check_pin(device_key,d[0]['secret_hash']):fail(401,'Invalid credentials')
                token=issue({'tenant':self.tenant,'actor':actor,'device':device,'role':s[0]['role']},self.secret)
                return self.send_json(200,{'token':token,'role':s[0]['role'],'tenant_id':self.tenant})
            identity=self.identity();actor=identity['actor'];device=identity['device'];role=identity['role']
            if self.command=='GET' and path=='/api/catalog':
                return self.send_json(200,self.db.read('SELECT m.id,m.name,m.price_ks,COALESCE(i.qty,0) qty FROM menu_items m LEFT JOIN inventory i ON m.tenant_id=i.tenant_id AND m.id=i.item_id WHERE m.tenant_id=? AND m.active=1',(self.tenant,)))
            if self.command=='GET' and path=='/api/sales':
                return self.send_json(200,self.db.read('SELECT invoice_number,total_ks,created_at,actor_user_id,device_id FROM sales WHERE tenant_id=? ORDER BY invoice_number DESC LIMIT 50',(self.tenant,)))
            if self.command=='POST' and path=='/api/checkout':
                if role not in ('admin','cashier'):fail(403,'Checkout not permitted for this role')
                return self.send_json(200,checkout(self.db,self.tenant,actor,device,self.body()))
            if self.command=='POST' and path=='/api/backup':
                if role!='admin':fail(403,'Admin only')
                root=os.environ.get('BACKUP_DIR',str((BASE.parent/'backups').resolve()))
                return self.send_json(200,{'backup':self.db.backup(root),'status':'verified'})
            if self.command=='POST' and path=='/api/restock':
                if role!='admin':fail(403,'Admin only')
                return self.send_json(200,restock(self.db,self.tenant,actor,device,self.body()))
            fail(404,'Not found')
        except HttpError as e:self.send_json(e.status,{'error':str(e)})
        except Exception as e:
            print('Host error',repr(e),file=sys.stderr)
            self.send_json(503 if 'locked' in str(e).lower() else 500,{'error':'Host busy or internal error; retry using SAME client_txn_uuid'})
    def do_GET(self):self.handle_call()
    def do_POST(self):self.handle_call()
def bootstrap(db):
    tenant=os.environ['TENANT_ID'];pin=os.environ['ADMIN_PIN'];dev=os.environ['DEVICE_KEY']
    if len(pin)<8 or len(dev)<16:raise ValueError('Admin PIN min 8 chars; device key min 16 chars')
    with db.write() as c:
        c.execute('INSERT OR IGNORE INTO tenants VALUES(?,?)',(tenant,os.environ.get('TENANT_NAME','Restaurant')))
        c.execute('INSERT OR IGNORE INTO invoice_counters(tenant_id) VALUES(?)',(tenant,))
        c.execute('INSERT OR IGNORE INTO staff VALUES(?,?,?,?,?,1)',(tenant,'admin','Administrator',pin_hash(pin),'admin'))
        c.execute('INSERT OR IGNORE INTO devices VALUES(?,?,?,1)',(tenant,'HOST1','Host terminal'))
        c.execute('INSERT OR IGNORE INTO device_secrets VALUES(?,?,?)',(tenant,'HOST1',pin_hash(dev)))
        for i in range(1,6):
            staff_id='staff'+str(i);device_id='DEVICE'+str(i)
            c.execute('INSERT OR IGNORE INTO staff VALUES(?,?,?,?,?,1)',(tenant,staff_id,'Staff '+str(i),pin_hash(pin),'cashier'))
            c.execute('INSERT OR IGNORE INTO devices VALUES(?,?,?,1)',(tenant,device_id,'Terminal '+str(i)))
            c.execute('INSERT OR IGNORE INTO device_secrets VALUES(?,?,?)',(tenant,device_id,pin_hash(dev)))
        c.execute('INSERT OR IGNORE INTO menu_items VALUES(?,?,?,?,1)',(tenant,'food1','Rice',5000))
        c.execute('INSERT OR IGNORE INTO inventory VALUES(?,?,?)',(tenant,'food1',50))
def main():
    os.environ.setdefault('DB_PATH',str((BASE.parent/'data'/'pos.sqlite3').resolve()))
    db_file=__import__('storage').ensure_local(os.environ['DB_PATH'])
    db_file.parent.mkdir(parents=True,exist_ok=True)
    lock_file=open(str(db_file)+'.host.lock','a+b')
    if os.name=='nt':
        import msvcrt
        lock_file.seek(0);lock_file.write(b'\\0');lock_file.flush();lock_file.seek(0)
        try:msvcrt.locking(lock_file.fileno(),msvcrt.LK_NBLCK,1)
        except OSError:raise SystemExit('Host already running for this DB')
    else:
        import fcntl
        try:fcntl.flock(lock_file.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError:raise SystemExit('Host already running for this DB')
    db=Storage(os.environ['DB_PATH'])
    secret=os.environ.get('HOST_SIGNING_SECRET','')
    if len(secret)<32:raise ValueError('HOST_SIGNING_SECRET must have >=32 random chars')
    if len(os.environ.get('TENANT_ID',''))<2:raise ValueError('TENANT_ID required')
    if len(sys.argv)>1 and sys.argv[1]=='bootstrap':bootstrap(db);print('Bootstrap initialized. Change default staff PINs/device keys before production use.');return
    if len(sys.argv)>1 and sys.argv[1]=='backup':
        loc=os.environ.get('BACKUP_DIR',str((BASE.parent/'backups').resolve()));print(db.backup(loc));return
    App.db=db;App.secret=secret;App.tenant=os.environ['TENANT_ID'];host=os.environ.get('HOST_BIND','127.0.0.1');port=int(os.environ.get('PORT','8765'))
    print('LAN POS started on',host,port,'DB:',db.path)
    http.server.ThreadingHTTPServer((host,port),App).serve_forever()
if __name__=='__main__':main()

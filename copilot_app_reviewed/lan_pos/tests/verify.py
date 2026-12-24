import sys,tempfile,uuid,threading,concurrent.futures,sqlite3
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'host'))
from storage import Storage,ensure_local
from service import checkout,restock,HttpError
def ticket(n):return {'client_txn_uuid':str(uuid.uuid4()),'items':[{'item_id':'food1','qty':1}],'discount_ks':0,'payments':[{'method':'cash','amount_ks':5000}]}
with tempfile.TemporaryDirectory(prefix='lanpos_local_') as d:
 db=Storage(Path(d)/'pos.sqlite3')
 with db.write() as c:
  c.execute('INSERT INTO tenants VALUES (?,?)',('t1','Demo'))
  c.execute("INSERT INTO staff VALUES('t1','a','Alice','hash','cashier',1)")
  c.execute("INSERT INTO devices VALUES('t1','d','D',1)")
  c.execute("INSERT INTO menu_items VALUES('t1','food1','Food',5000,1)")
  c.execute("INSERT INTO inventory VALUES('t1','food1',3)")
  c.execute("INSERT INTO menu_items VALUES('t1','food2','Replay test',1000,1)")
  c.execute("INSERT INTO inventory VALUES('t1','food2',1)")
  c.execute("INSERT INTO invoice_counters VALUES('t1',1)")
 request=ticket(1);barrier=threading.Barrier(5)
 def worker(i):
  barrier.wait()
  try:return checkout(db,'t1','a','d',request if i==0 else ticket(i))
  except HttpError as e:return e.status
 with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:out=list(pool.map(worker,range(5)))
 success=[x for x in out if isinstance(x,dict)]
 assert len(success)==3,out
 assert len({x['invoice_number'] for x in success})==3
 assert db.read("SELECT qty FROM inventory WHERE tenant_id='t1' AND item_id='food1'")[0]['qty']==0
 assert db.read("SELECT COUNT(*) AS c FROM payments WHERE tenant_id='t1'")[0]['c']==3
 replay_ticket={'client_txn_uuid':str(uuid.uuid4()),'items':[{'item_id':'food2','qty':1}],'discount_ks':0,'payments':[{'method':'cash','amount_ks':1000}]}
 first=checkout(db,'t1','a','d',replay_ticket);replay=checkout(db,'t1','a','d',replay_ticket)
 assert replay==first,(replay,first)
 assert db.read("SELECT COUNT(*) AS c FROM stock_movements")[0]['c']==4
 changed={**replay_ticket,'discount_ks':1}
 try:checkout(db,'t1','a','d',changed);raise AssertionError('key reuse accepted')
 except HttpError as e:assert e.status==409
 assert db.read('SELECT COUNT(*) AS c FROM sales')[0]['c']==4
 backup=db.backup(Path(d)/'backups');copy=sqlite3.connect(backup)
 assert copy.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
 assert copy.execute('SELECT count(*) FROM sales').fetchone()[0]==4;copy.close()
 for bad in ('//server/share/pos.db','\\\\server\\share\\pos.db','smb://server/pos.db','relative.db'):
  try:ensure_local(bad);raise AssertionError('Illegal path accepted '+bad)
  except ValueError:pass
 print('PASS: 5-device race, 3 stock units, unique invoice numbers, duplicate replay, key mismatch, backup integrity, network path denial')

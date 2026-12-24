PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS staff (
 tenant_id TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,pin_hash TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN('admin','cashier','waiter')),active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),
 PRIMARY KEY(tenant_id,id),FOREIGN KEY(tenant_id) REFERENCES tenants(id));
CREATE TABLE IF NOT EXISTS devices (tenant_id TEXT NOT NULL,id TEXT NOT NULL,label TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),PRIMARY KEY(tenant_id,id),FOREIGN KEY(tenant_id) REFERENCES tenants(id));
CREATE TABLE IF NOT EXISTS menu_items (tenant_id TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,price_ks INTEGER NOT NULL CHECK(price_ks>=0),active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),PRIMARY KEY(tenant_id,id),FOREIGN KEY(tenant_id) REFERENCES tenants(id));
CREATE TABLE IF NOT EXISTS inventory (tenant_id TEXT NOT NULL,item_id TEXT NOT NULL,qty INTEGER NOT NULL DEFAULT 0 CHECK(qty>=0),PRIMARY KEY(tenant_id,item_id),FOREIGN KEY(tenant_id,item_id) REFERENCES menu_items(tenant_id,id));
CREATE TABLE IF NOT EXISTS invoice_counters (tenant_id TEXT PRIMARY KEY,next_number INTEGER NOT NULL DEFAULT 1 CHECK(next_number>0),FOREIGN KEY(tenant_id) REFERENCES tenants(id));
CREATE TABLE IF NOT EXISTS committed_requests (
 tenant_id TEXT NOT NULL,client_txn_uuid TEXT NOT NULL,request_hash TEXT NOT NULL,kind TEXT NOT NULL,actor_user_id TEXT NOT NULL,device_id TEXT NOT NULL,response_json TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),PRIMARY KEY(tenant_id,client_txn_uuid),
 FOREIGN KEY(tenant_id,actor_user_id) REFERENCES staff(tenant_id,id),FOREIGN KEY(tenant_id,device_id) REFERENCES devices(tenant_id,id));
CREATE UNIQUE INDEX IF NOT EXISTS ux_committed_requests_tenant_txn ON committed_requests(tenant_id,client_txn_uuid);
CREATE TABLE IF NOT EXISTS sales (
 tenant_id TEXT NOT NULL,id TEXT NOT NULL,invoice_number INTEGER NOT NULL,client_txn_uuid TEXT NOT NULL,actor_user_id TEXT NOT NULL,device_id TEXT NOT NULL,
 subtotal_ks INTEGER NOT NULL CHECK(subtotal_ks>=0),discount_ks INTEGER NOT NULL DEFAULT 0 CHECK(discount_ks>=0),total_ks INTEGER NOT NULL CHECK(total_ks=subtotal_ks-discount_ks),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,invoice_number),UNIQUE(tenant_id,client_txn_uuid),
 FOREIGN KEY(tenant_id,actor_user_id) REFERENCES staff(tenant_id,id),FOREIGN KEY(tenant_id,device_id) REFERENCES devices(tenant_id,id));
CREATE TABLE IF NOT EXISTS sale_lines (tenant_id TEXT NOT NULL,id TEXT NOT NULL,sale_id TEXT NOT NULL,item_id TEXT NOT NULL,name_snapshot TEXT NOT NULL,unit_price_ks INTEGER NOT NULL CHECK(unit_price_ks>=0),qty INTEGER NOT NULL CHECK(qty>0),line_total_ks INTEGER NOT NULL CHECK(line_total_ks=unit_price_ks*qty),PRIMARY KEY(tenant_id,id),FOREIGN KEY(tenant_id,sale_id) REFERENCES sales(tenant_id,id),FOREIGN KEY(tenant_id,item_id) REFERENCES menu_items(tenant_id,id));
CREATE TABLE IF NOT EXISTS payments (tenant_id TEXT NOT NULL,id TEXT NOT NULL,sale_id TEXT NOT NULL,method TEXT NOT NULL CHECK(method IN('cash','card','mobile')),amount_ks INTEGER NOT NULL CHECK(amount_ks>=0),PRIMARY KEY(tenant_id,id),FOREIGN KEY(tenant_id,sale_id) REFERENCES sales(tenant_id,id));
CREATE TABLE IF NOT EXISTS stock_movements (tenant_id TEXT NOT NULL,id TEXT NOT NULL,item_id TEXT NOT NULL,sale_id TEXT,delta_qty INTEGER NOT NULL CHECK(delta_qty<>0),reason TEXT NOT NULL CHECK(reason IN('sale','restock','adjustment')),actor_user_id TEXT NOT NULL,device_id TEXT NOT NULL,client_txn_uuid TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),PRIMARY KEY(tenant_id,id),FOREIGN KEY(tenant_id,item_id) REFERENCES menu_items(tenant_id,id),FOREIGN KEY(tenant_id,sale_id) REFERENCES sales(tenant_id,id),FOREIGN KEY(tenant_id,actor_user_id) REFERENCES staff(tenant_id,id),FOREIGN KEY(tenant_id,device_id) REFERENCES devices(tenant_id,id));
CREATE INDEX IF NOT EXISTS ix_stock_movements_item ON stock_movements(tenant_id,item_id,created_at);
CREATE TABLE IF NOT EXISTS audit_log (tenant_id TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL,actor_user_id TEXT NOT NULL,device_id TEXT NOT NULL,client_txn_uuid TEXT NOT NULL,details_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),PRIMARY KEY(tenant_id,id),FOREIGN KEY(tenant_id,actor_user_id) REFERENCES staff(tenant_id,id),FOREIGN KEY(tenant_id,device_id) REFERENCES devices(tenant_id,id));
CREATE TABLE IF NOT EXISTS device_secrets (tenant_id TEXT NOT NULL,device_id TEXT NOT NULL,secret_hash TEXT NOT NULL,PRIMARY KEY(tenant_id,device_id),FOREIGN KEY(tenant_id,device_id) REFERENCES devices(tenant_id,id));

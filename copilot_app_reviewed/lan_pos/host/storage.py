"""Single host-only SQLite writer. No network mounted database files."""
import os, re, sqlite3, threading, time
from pathlib import Path
from contextlib import contextmanager
WRITE_LOCK=threading.RLock()
def ensure_local(path):
    value=str(path)
    if not value or value.startswith(('\\\\','//')) or re.match(r'^(smb|nfs|cifs|file):',value,re.I): raise ValueError('Network/UNC/URI SQLite paths forbidden')
    if os.name=='nt':
        if not re.match(r'^[A-Za-z]:[\\/]',value): raise ValueError('Use an absolute local drive path')
        drive=value[0].upper()+':'
        import ctypes
        if ctypes.windll.kernel32.GetDriveTypeW(drive+'\\') != 3: raise ValueError('SQLite must be on a fixed local disk')
    else:
        if not Path(value).is_absolute(): raise ValueError('Use an absolute LOCAL db path')
        resolved=Path(value).expanduser().resolve()
        if Path('/proc/mounts').exists():
            mounts=[]
            for line in Path('/proc/mounts').read_text().splitlines():
                fields=line.split()
                if len(fields)>=3:
                    mount=fields[1].replace('\\040',' ')
                    if resolved==Path(mount) or Path(mount) in resolved.parents: mounts.append((len(mount),fields[2],fields[0]))
            if mounts:
                _,fs,device=max(mounts)
                if fs.lower() in {'nfs','nfs4','cifs','smbfs','sshfs','fuse.sshfs','davfs','9p','fuse.rclone'} or device.startswith(('//','\\\\')): raise ValueError('SQLite on remote filesystem forbidden: '+fs)
    return Path(value).resolve()
class Storage:
    def __init__(self,filename):
        self.path=ensure_local(filename);self.path.parent.mkdir(parents=True,exist_ok=True)
        self.conn=sqlite3.connect(str(self.path),timeout=5,check_same_thread=False,isolation_level=None)
        self.conn.row_factory=sqlite3.Row
        self.conn.execute('PRAGMA busy_timeout=5000');self.conn.execute('PRAGMA journal_mode=WAL')
        self.conn.execute('PRAGMA synchronous=NORMAL');self.conn.execute('PRAGMA foreign_keys=ON')
        if self.conn.execute('PRAGMA journal_mode').fetchone()[0].lower()!='wal': raise RuntimeError('WAL initialization failed')
        with WRITE_LOCK:self.conn.executescript((Path(__file__).parent/'schema.sql').read_text('utf-8'))
    @contextmanager
    def write(self):
        with WRITE_LOCK:
            try:self.conn.execute('BEGIN IMMEDIATE');yield self.conn;self.conn.execute('COMMIT')
            except Exception:
                if self.conn.in_transaction:self.conn.execute('ROLLBACK')
                raise
    def read(self,sql,args=()):
        with WRITE_LOCK:return [dict(r) for r in self.conn.execute(sql,args).fetchall()]
    def backup(self,backup_root):
        root=ensure_local(backup_root);root.mkdir(parents=True,exist_ok=True)
        with WRITE_LOCK:
            result=self.conn.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()
            if result[0]!=0:raise RuntimeError('WAL checkpoint busy; backup not created')
            dest=root/(time.strftime('%Y%m%d-%H%M%S')+'-'+str(time.time_ns())+'.sqlite3')
            backup_conn=sqlite3.connect(str(dest),timeout=5)
            try:
                self.conn.backup(backup_conn)
                check=backup_conn.execute('PRAGMA integrity_check').fetchone()[0]
                if check!='ok':raise RuntimeError('Backup integrity failure: '+check)
            except Exception:
                backup_conn.close();dest.unlink(missing_ok=True);raise
            finally:
                try:backup_conn.close()
                except Exception:pass
            return str(dest)

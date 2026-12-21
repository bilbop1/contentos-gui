"""Verify the actual SQLite migration and locks independently of the HTTP response."""
import json
import sqlite3
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = """
const {DatabaseSync}=require('node:sqlite');
const {cutLedger}=require('./server/cuts.mjs');
const db=new DatabaseSync(process.argv[1]);
const cuts=cutLedger(db);
const item=n=>({id:'harbor.river',hash:String(n).repeat(64),kind:'video'});
const v=Number(process.argv[2]);
const result=cuts.registerCut(item(v),v);
let unlocked=false;
try {cuts.record(item(1),'ready','Watch','lead',30);unlocked=true;} catch(e){if(e.status!==409)throw e;}
console.log(JSON.stringify({older:result.older,unlocked,blocked:cuts.blocked(item(1).id,item(1).hash)}));
db.close();
"""


def test_older_cut_stays_out_after_restart_and_rejection_survives(tmp_path):
    path = tmp_path / "desk.sqlite"
    with sqlite3.connect(path) as db:
        db.execute("""CREATE TABLE cut_events(seq INTEGER PRIMARY KEY, itemId TEXT,
            sha256 TEXT, master TEXT, state TEXT, reason TEXT, updatedAt INTEGER,
            updatedBy TEXT, activeWorker TEXT)""")
        db.execute("INSERT INTO cut_events VALUES(1,'harbor.river',?,NULL,'rejected','Audio',10,'owner',NULL)", ("1"*64,))
    for n, older in ((2, False), (3, False), (1, True), (2, True)):
        run = subprocess.run(
            ["node", "-e", SCRIPT, str(path), str(n)], cwd=ROOT, capture_output=True,
            check=True, text=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        assert json.loads(run.stdout) == {"older": older, "unlocked": False, "blocked": True}
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT sha256,state FROM cut_events").fetchall() == [("1"*64, "rejected")]
        assert db.execute("SELECT sha256 FROM cut_versions ORDER BY seq").fetchall() == [(str(n)*64,) for n in (1, 2, 3)]

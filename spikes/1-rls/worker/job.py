import time, psycopg
def conn(u, p): return psycopg.connect(f"host=db dbname=duebird user={u} password={p}", autocommit=True)
Q = "UPDATE invoices SET status='overdue' WHERE status='sent' AND due_date < current_date"
unsafe, safe = conn("unsafe_worker", "unsafe-spike-pw"), conn("duebird_worker", "worker-spike-pw")

print("C2 CONTROL BYPASSRLS, no filter, org 7 set:", end=" ")
with unsafe.transaction():
    unsafe.execute("SET LOCAL app.current_org = '7'")
    print(unsafe.execute("SELECT count(DISTINCT org_id) FROM invoices").fetchone()[0], "organizations visible")
print("2  worker role, no filter, org 7 set:", end=" ")
with safe.transaction():
    safe.execute("SET LOCAL app.current_org = '7'")
    print(safe.execute("SELECT array_agg(DISTINCT org_id) FROM invoices").fetchone()[0], "visible")
print("2  worker role writes a row for org 8 while set to org 7:", end=" ")
try:
    with safe.transaction():
        safe.execute("SET LOCAL app.current_org = '7'")
        safe.execute("INSERT INTO invoices(org_id,status,due_date,total) VALUES (8,'draft',current_date,1)")
    print("ALLOWED")
except psycopg.Error as e: print("refused:", str(e).splitlines()[0])

def reset():
    with unsafe.transaction(): unsafe.execute("UPDATE invoices SET status='sent' WHERE status='overdue'")
s = time.time()
with unsafe.transaction(): n = unsafe.execute(Q).rowcount
print(f"1  one cross-tenant statement: {n} rows in {time.time()-s:.2f}s"); reset(); unsafe.execute("VACUUM")
s = time.time(); n = 0; slow = 0
for (o,) in safe.execute("SELECT id FROM organizations").fetchall():
    b = time.time()
    with safe.transaction():
        safe.execute("SELECT set_config('app.current_org', %s, true)", (str(o),)); n += safe.execute(Q).rowcount
    slow = max(slow, time.time() - b)
print(f"1  one transaction per organization, 1,000 organizations: {n} rows in {time.time()-s:.2f}s (slowest organization {slow:.2f}s)")

import sys, time, urllib.request, urllib.error
host, src, out = sys.argv[1:4]
t = time.time()
try:
    b = urllib.request.urlopen(f"http://{host}:9000/render", data=open(src, "rb").read(), timeout=40).read()
    open(out, "wb").write(b); print(f"{src}: {len(b)//1024} KB PDF in {time.time()-t:.1f}s")
except urllib.error.HTTPError as e: print(f"{src}: refused ({e.read().decode()}) after {time.time()-t:.1f}s")

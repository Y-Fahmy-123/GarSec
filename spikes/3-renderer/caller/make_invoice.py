"""A realistic invoice with everything embedded: logo as a data URI, Arabic and English text."""
import base64
logo = base64.b64encode(b'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" rx="8" fill="#1f4e79"/><text x="60" y="26" font-size="18" fill="#fff" text-anchor="middle" font-family="sans-serif">Nile Co</text></svg>').decode()
rows = "".join(f"<tr><td>{i}</td><td>Consulting hours, week {i}<br><span dir=rtl>ساعات استشارية، الأسبوع {i}</span></td><td>{i*3}</td><td>1,250.00</td></tr>" for i in range(1, 13))
open("invoice.html", "w", encoding="utf-8").write(f"""<!doctype html><meta charset=utf-8><style>body{{font-family:sans-serif;margin:30px}}table{{width:100%;border-collapse:collapse}}td,th{{border-bottom:1px solid #ccc;padding:6px;text-align:left}}</style>
<img src="data:image/svg+xml;base64,{logo}"><h1>Invoice INV-0042 <span dir=rtl>فاتورة رقم ٤٢</span></h1><p>Bill to: شركة المثال للتجارة (Example Trading)</p><table><tr><th>#</th><th>Description</th><th>Qty</th><th>Price (EGP)</th></tr>{rows}</table>""")
open("endless.html", "w").write('<h1>never loads</h1><script>while(true){}</script><img src="http://canary/slow">')

"""Yeni sürüm yayınla: sürümü artır, Setup.exe derle, GitHub'a gönder, release aç ve exe'yi yükle.

Kullanım (ANKA-SIM-Oyun klasöründe):  python tools/yayinla.py "Bu sürümde ne değişti"
Yarıda kaldıysa (exe yüklenmediyse):   python tools/yayinla.py --yukle
GitHub girişi bilgisayarda kayıtlı git girişinden alınır; hiçbir yere yazdırılmaz.
"""
import json, os, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = "RembeLL0/ANKA-SIM"
EXE_NAME = "ANKA-SIM-Setup.exe"   # sabit ad: .../releases/latest/download/ANKA-SIM-Setup.exe hep en yeni sürümü indirir


def run(*cmd, **kw):
    print(">", " ".join(cmd), flush=True)
    return subprocess.run(cmd, cwd=ROOT, check=True, shell=(os.name == "nt" and cmd[0] == "npm"), **kw)


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "--yukle":
        return upload_only()
    notes = sys.argv[1] if len(sys.argv) > 1 else "Güncelleme"
    pj = os.path.join(ROOT, "package.json")
    pkg = json.load(open(pj, encoding="utf-8"))
    a, b, c = map(int, pkg["version"].split("."))
    ver = f"{a}.{b}.{c + 1}"
    pkg["version"] = ver
    json.dump(pkg, open(pj, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print("sürüm:", ver)

    run("npm", "run", "dist")
    exe = os.path.join(ROOT, "dist", EXE_NAME)
    if not os.path.exists(exe):
        sys.exit("exe bulunamadı: " + exe)

    run("git", "add", "-A")
    run("git", "commit", "-q", "-m", f"Sürüm {ver}: {notes}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>")
    run("git", "push", "-q")

    rel = create_release(ver, notes)
    upload(rel)


def gh():
    out = subprocess.run(["git", "credential", "fill"], input="protocol=https\nhost=github.com\nusername=RembeLL0\n\n",
                         capture_output=True, text=True, check=True, cwd=ROOT).stdout
    tok = dict(l.split("=", 1) for l in out.splitlines() if "=" in l).get("password")
    if not tok:
        sys.exit("GitHub girişi bulunamadı")
    H = {"Authorization": "Bearer " + tok, "Accept": "application/vnd.github+json", "User-Agent": "anka-yayinla"}

    def api(url, method="GET", data=None, ctype="application/json"):
        r = urllib.request.Request(url, data=data, method=method, headers=dict(H, **{"Content-Type": ctype}))
        with urllib.request.urlopen(r, timeout=900) as res:
            body = res.read()
            return json.loads(body) if body else None
    return api


def create_release(ver, notes):
    api = gh()
    body = (f"ANKA-HUT tanıtım günü uçuş oyunu, sürüm {ver}.\n\n**Bu sürümde:** {notes}\n\n"
            f"**Kurulum:** Aşağıdan `{EXE_NAME}` dosyasını indir ve çalıştır. Eski sürüm kuruluysa üzerine kurulur. "
            "Windows \"bilinmeyen yayımcı\" uyarısı verirse **Ek bilgi → Yine de çalıştır**'a bas.")
    rel = api(f"https://api.github.com/repos/{REPO}/releases", "POST",
              json.dumps({"tag_name": f"v{ver}", "target_commitish": "main", "name": f"ANKA-SIM {ver}", "body": body}).encode())
    return rel


def upload(rel):
    api = gh()
    for a in rel.get("assets", []):
        api(a["url"], "DELETE")
    exe = os.path.join(ROOT, "dist", EXE_NAME)
    with open(exe, "rb") as f:
        data = f.read()
    up = rel["upload_url"].split("{")[0] + "?name=" + EXE_NAME
    res = api(up, "POST", data, "application/octet-stream")
    print("yüklendi:", res["name"], res["size"], "bayt")
    print("sürüm sayfası:", rel["html_url"])
    print("indirme:", f"https://github.com/{REPO}/releases/latest/download/{EXE_NAME}")



def upload_only():
    ver = json.load(open(os.path.join(ROOT, "package.json"), encoding="utf-8"))["version"]
    api = gh()
    upload(api(f"https://api.github.com/repos/{REPO}/releases/tags/v{ver}"))


if __name__ == "__main__":
    main()

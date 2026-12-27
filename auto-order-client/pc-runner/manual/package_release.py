"""Build a Windows test kit and an extension-only upload archive. Never publish."""
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent
EXT = ROOT / "extension"
FILES = set(("manifest.json popup.html popup.js prepare.js bridge.js checkout.js "
             "card-tax.js worker.js recovery.js session-watch.js offer_rules.js offer_scan.js direct.js expense.js cancel-check.html cancel-check.js cancel-input.js multi.js CPKR_CART.js CPKR_PRODUCT.js").split())


def pack(entries):
    stream = io.BytesIO()
    with ZipFile(stream, "w") as archive:
        for name, data in sorted(entries.items()):
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED)
    stream.seek(0)
    with ZipFile(stream) as archive:
        if set(archive.namelist()) != set(entries) or archive.testzip():
            raise ValueError("ZIP verification failed")
    return stream.getvalue()


def build(out):
    if {p.name for p in EXT.iterdir()} != FILES:
        raise ValueError("Review extension file list before packaging")
    assets = {name: (EXT / name).read_bytes() for name in FILES}
    manifest = json.loads(assets["manifest.json"])
    version = manifest["version"]
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,3}", version):
        raise ValueError("Invalid version")
    for name in sorted(FILES):
        if name.endswith(".js"):
            subprocess.run(["node", "--check", str(EXT / name)], check=True)
    kit = {"extension/" + k: v for k, v in assets.items()}
    for name in ("Connect.ps1", "Launch.ps1", "Startup.ps1", "README.md"):
        kit[name] = (ROOT / name).read_bytes()
    prefix = "Glomart-Dispatch-" + version
    files = {prefix + "-extension.zip": pack(assets), prefix + "-windows-test.zip": pack(kit)}
    files[prefix + "-SHA256.txt"] = "".join(
        f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in files.items()
    ).encode()
    out.mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        target = out / name
        if target.exists() and target.read_bytes() != data:
            raise ValueError(f"Different artifact exists: {name}. Review the version.")
    for name, data in files.items():
        if not (out / name).exists():
            with (out / name).open("xb") as dest:
                dest.write(data)
        print(name)


if __name__ == "__main__":
    build(Path(sys.argv[1]))

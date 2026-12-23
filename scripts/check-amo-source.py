#!/usr/bin/env python3
"""Verify two independently built AMO source ZIPs without extracting them."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import stat
from zipfile import ZipFile, BadZipFile

DEFAULTS = ("LICENSE", "TRADEMARKS.md", "THIRD_PARTY_NOTICES.md", "package.json",
            "pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/extension/wxt.config.ts",
            "scripts/assets/clean-wxt-output.mjs")

def digest(path):
    with path.open("rb") as f:
        from hashlib import file_digest
        return file_digest(f, "sha256").hexdigest()

def verify(first, second, checkout, required):
    if first.samefile(second):
        raise ValueError("provide separate copies of outputs from independent builds")
    a, b = digest(first), digest(second)
    if a != b:
        raise ValueError("independent source ZIPs differ in SHA-256")
    with ZipFile(first) as z:
        seen = set()
        for i in z.infolist():
            n = i.filename.removesuffix("/")
            parts = n.split("/")
            if (not n or "\\" in n or ":" in n or any(
                    not p or p in (".", "..") or p.rstrip(" .") != p
                    or re.search(r"[\x00-\x1f]", p) for p in parts)):
                raise ValueError(f"nonportable archive entry: {i.filename!r}")
            if n.casefold() in seen:
                raise ValueError(f"duplicate archive entry: {i.filename!r}")
            seen.add(n.casefold())
            mode = stat.S_IFMT(i.external_attr >> 16)
            if mode not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError(f"special-file archive entry: {i.filename!r}")
            if any(p.casefold() in (".git", ".output", "node_modules") or
                   p.casefold().startswith(".env") for p in parts):
                raise ValueError(f"unexpected archive entry: {i.filename!r}")
        corrupt = z.testzip()
        if corrupt is not None:
            raise ValueError(f"CRC verification failed: {corrupt!r}")
        for n in required:
            f = (checkout / n).resolve()
            if not f.is_relative_to(checkout) or not f.is_file():
                raise ValueError(f"required checkout file absent or unsafe: {n!r}")
            try:
                data = z.read(n)
            except KeyError:
                raise ValueError(f"required source ZIP entry missing: {n!r}") from None
            if not data or sha256(data).hexdigest() != digest(f):
                raise ValueError(f"ZIP entry does not match checkout: {n!r}")
        return {"source_zip": first.name, "bytes": first.stat().st_size,
                "sha256": a, "archive_entries": len(seen),
                "required_checkout_files": sorted(required),
                "independent_archives_byte_identical": True}

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("first", type=Path)
    p.add_argument("second", type=Path)
    p.add_argument("--checkout", type=Path, default=Path.cwd())
    p.add_argument("--notice", action="append", default=[], metavar="CHECKOUT_RELATIVE_PATH",
                   help="additional notice file required byte-for-byte in the archive")
    args = p.parse_args()
    try:
        result = verify(args.first, args.second, args.checkout.resolve(),
                        set(DEFAULTS).union(args.notice))
    except (ValueError, OSError, BadZipFile, RuntimeError) as exc:
        p.exit(1, f"AMO source ZIP check failed: {exc}\n")
    print(json.dumps(result, indent=2))

if __name__ == "__main__":
    main()

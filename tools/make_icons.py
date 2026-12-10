"""Draw AdVault's icon (violet rounded square, white bookmark) as PNGs, no dependencies."""
import struct, zlib, sys, pathlib
def png(n, path):
    rows = []
    r = n * 0.22
    for y in range(n):
        row = bytearray([0])
        for x in range(n):
            cx, cy = x + .5, y + .5
            # rounded square mask
            dx = max(r - cx, 0, cx - (n - r)); dy = max(r - cy, 0, cy - (n - r))
            inside = dx * dx + dy * dy <= r * r
            # bookmark: rect from 30%..70% x, 22%..80% y with a V notch at the bottom
            bx0, bx1, by0, by1 = n * .32, n * .68, n * .2, n * .8
            notch = by1 - (n * .16) * (1 - abs(cx - n / 2) / ((bx1 - bx0) / 2))
            mark = bx0 <= cx <= bx1 and by0 <= cy <= by1 and cy <= notch
            if not inside: row += bytes([0, 0, 0, 0])
            elif mark: row += bytes([255, 255, 255, 255])
            else: row += bytes([91, 61, 245, 255])
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    pathlib.Path(path).write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", n, n, 8, 6, 0, 0, 0)) + chunk(b"IDAT", raw) + chunk(b"IEND", b""))
out = pathlib.Path(sys.argv[1])
for n in (16, 32, 48, 128, 512):
    png(n, out / f"icon-{n}.png")

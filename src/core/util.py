# SPDX-License-Identifier: GPL-2.0-or-later
import re, logging, sys, os, stat, shutil, struct, subprocess, zlib, time, hashlib, lzma
from contextlib import contextmanager
from ctypes import *


if sys.platform == 'darwin':
    lzfse = CDLL('libcompression.dylib')
else:
    lzfse = None

COMPRESSION_LZFSE = 0x801
CHUNK_SIZE = 0x10000

SUCCESS = 25
logging.addLevelName(SUCCESS, "SUCCESS")
user_log = logging.getLogger("installer.user")

CORE_DIR = os.path.dirname(os.path.abspath(__file__))

DISTRO = os.environ.get("DISTRO", "Asahi Linux")
DISTRO_DOCS = os.environ.get("DISTRO_DOCS", "https://alx.sh/w")

def ssize(v):
    suffixes = ["B", "KB", "MB", "GB", "TB"]
    for i in suffixes:
        if v < 1000 or i == suffixes[-1]:
            if isinstance(v, int):
                return f"{v} {i}"
            else:
                return f"{v:.2f} {i}"
        v /= 1000

def psize(v, align=None):
    v = v.upper().replace(" ", "")
    base = 1000
    if v[-2] == "I":
        base = 1024
        v = v[:-2] + v[-1]
    suffixes = {"TB": 4, "GB": 3, "MB": 2, "KB": 1, "B": 0, "": 0}
    for suffix, power in suffixes.items():
        if v.endswith(suffix):
            val = int(float(v[:-len(suffix)]) * (base ** power))
            break
    else:
        return None
    if align is not None:
        if isinstance(align, str):
            align = psize(align)
            assert align is not None
        val = align_up(val, align)
    return val

def split_ver(s):
    parts = re.split(r"[-,. ]", s)
    parts2 = []
    for i in parts:
        try:
            parts2.append(int(i))
        except ValueError:
            parts2.append(i)
    if len(parts2) > 3 and parts2[-2] == "beta":
        parts2[-3] -= 1
        parts2[-2] = 99
    return tuple(parts2)

def align_up(v, a=16384):
    return (v + a - 1) & ~(a - 1)

align = align_up

def align_down(v, a=16384):
    return v & ~(a - 1)

class PBZX:
    def __init__(self, istream, osize):
        self.istream = istream
        self.osize = osize
        self.buf = b""
        self.p = 0
        self.total_read = 0

        hdr = istream.read(12)
        magic, blocksize = struct.unpack(">4sQ", hdr)
        assert magic == b"pbzx"

    def read(self, size):
        if (len(self.buf) - self.p) >= size:
            d = self.buf[self.p:self.p + size]
            self.p += len(d)
            return d

        bp = [self.buf[self.p:]]
        self.p = 0

        avail = len(bp[0])
        while avail < size and self.total_read < self.osize:
            hdr = self.istream.read(16)
            if not hdr:
                raise Exception("End of compressed data but more expected")

            uncompressed_size, compressed_size = struct.unpack(">QQ", hdr)
            blk = self.istream.read(compressed_size)
            if uncompressed_size != compressed_size:
                blk = lzma.decompress(blk, format=lzma.FORMAT_XZ)
            bp.append(blk)
            avail += len(blk)
            self.total_read += len(blk)

        self.buf = b"".join(bp)
        d = self.buf[self.p:self.p + size]
        self.p += len(d)
        return d

class PackageInstaller:
    def __init__(self, progress_cb=None):
        self.progress_cb = progress_cb
        self._progress_scope = None

    def progress_size(self, paths=(), trees=()):
        total = sum(self.pkg.getinfo(self.path(path)).file_size for path in paths)
        infolist = self.pkg.infolist()
        for tree in trees:
            prefix = self.path(tree)
            if not prefix.endswith("/"):
                prefix += "/"
            total += sum(
                info.file_size
                for info in infolist
                if info.filename.startswith(prefix)
                and not info.is_dir()
                and not stat.S_ISLNK(info.external_attr >> 16)
            )
        return total

    @contextmanager
    def progress_scope(self, total):
        previous = self._progress_scope
        scope = {"total": total, "completed": 0}
        self._progress_scope = scope
        try:
            yield
            if self.progress_cb and total > 0:
                self.progress_cb(1.0, None)
        finally:
            self._progress_scope = previous

    def report_progress(self, fraction, rate=None, work_size=None, complete=False):
        if self.progress_cb:
            if self._progress_scope is None or work_size is None:
                self.progress_cb(fraction, rate)
                return
            total = self._progress_scope["total"]
            if total <= 0:
                return
            completed = self._progress_scope["completed"]
            overall = min(max((completed + fraction * work_size) / total, 0), 1)
            self.progress_cb(overall, rate)
            if complete:
                self._progress_scope["completed"] = min(total, completed + work_size)

    def path(self, path):
        return path

    def extract(self, src, dest):
        dest_path = os.path.join(dest, src)
        dest_dir = os.path.split(dest_path)[0]
        os.makedirs(dest_dir, exist_ok=True)
        self.extract_file(src, dest_path)

    def fdcopy(self, sfd, dfd, size=None):
        BLOCK = 16 * 1024 * 1024
        copied = 0
        bps = 0
        st = time.time()
        if self.ucache:
            self.ucache.bytes_read = 0
        while True:
            if size is not None and size != 0:
                self.report_progress(copied / size, bps, work_size=size)
            d = sfd.read(BLOCK)
            if not d:
                break
            dfd.write(d)
            copied += len(d)
            if self.ucache:
                bps = self.ucache.bytes_read / (time.time() - st)

        if size is not None:
            self.report_progress(1.0, work_size=size, complete=True)

    def copy_recompress(self, src, path):
        # For BXDIFF50 stuff in OTA images
        bxstream = self.pkg.open(src)
        assert bxstream.read(8) == b"BXDIFF50"
        bxstream.read(8)
        size, csize, zxsize = struct.unpack("<3Q", bxstream.read(24))
        assert csize == 0
        sha1 = bxstream.read(20)
        istream = PBZX(bxstream, size)
        self.stream_compress(istream, size, path, sha1=sha1)

    def copy_compress(self, src, path):
        info = self.pkg.getinfo(src)
        size = info.file_size
        istream = self.pkg.open(src)
        self.stream_compress(istream, size, path, crc=info.CRC)

    def stream_compress(self, istream, size, path, crc=None, sha1=None):
        with open(path, 'wb'):
            pass
        num_chunks = (size + CHUNK_SIZE - 1) // CHUNK_SIZE
        cur_pos = (num_chunks + 1) * 4
        table = []
        scratch = bytes(lzfse.compression_encode_scratch_buffer_size(COMPRESSION_LZFSE))
        outbuf = bytes(CHUNK_SIZE)
        st = time.time()
        if self.ucache:
            self.ucache.bytes_read = 0
        copied = 0
        bps = 0
        with open(path + '/..namedfork/rsrc', 'wb') as res_fork:
            res_fork.write(b'\0' * cur_pos)
            for i in range(num_chunks):
                table.append(cur_pos)
                inbuf = istream.read(CHUNK_SIZE)
                copied += len(inbuf)
                if self.ucache:
                    bps = self.ucache.bytes_read / (time.time() - st)
                self.report_progress(copied / size, bps, work_size=size)
                while 1:
                    csize = lzfse.compression_encode_buffer(outbuf, len(outbuf), inbuf, len(inbuf), scratch, COMPRESSION_LZFSE)
                    if csize == 0:
                        outbuf = bytes(len(outbuf) * 2)
                    else:
                        break
                res_fork.write(outbuf[:csize])
                cur_pos += csize
            table.append(cur_pos)
            res_fork.seek(0)
            for v in table:
                res_fork.write(struct.pack('<I', v))
        subprocess.run(["xattr", "-wx", "com.apple.decmpfs",
                        "66706D630C000000" + "".join(f"{((size >> 8*i) & 0xff):02x}" for i in range(8)),
                        path], check=True)
        os.chflags(path, stat.UF_COMPRESSED)

        if sha1 is not None:
            sha = hashlib.sha1()
            with open(path, 'rb') as result_file:
                while 1:
                    data = result_file.read(CHUNK_SIZE)
                    if len(data) == 0:
                        break
                    sha.update(data)
            if sha.digest() != sha1:
                raise Exception('Internal error: failed to recompress file: SHA1 mismatch')
        elif crc is not None:
            calc_crc = 0
            with open(path, 'rb') as result_file:
                while 1:
                    data = result_file.read(CHUNK_SIZE)
                    if len(data) == 0:
                        break
                    calc_crc = zlib.crc32(data, calc_crc)
            if crc != calc_crc:
                raise Exception('Internal error: failed to compress file: crc mismatch')
        else:
            raise Exception("No checksum available")

        self.report_progress(1.0, work_size=size, complete=True)

    def extract_file(self, src, dest, optional=False):
        src = self.path(src)
        self._extract_file(src, dest, optional)

    def _extract_file(self, src, dest, optional=False):
        logging.info(f"  {src} -> {dest}")
        try:
            info = self.pkg.getinfo(src)
            with self.pkg.open(src) as sfd, \
                open(dest, "wb") as dfd:
                logging.info(f"  {src} -> {dest}")
                self.fdcopy(sfd, dfd, info.file_size)
        except KeyError:
            if not optional:
                raise
            logging.info(f"    (SKIPPED)")

    def extract_tree(self, src, dest):
        src = self.path(src)
        if src[-1] != "/":
            src += "/"
        logging.info(f"  {src}* -> {dest}")

        infolist = self.pkg.infolist()

        for info in infolist:
            name = info.filename
            if not name.startswith(src):
                continue
            subpath = name[len(src):]
            assert subpath[0:1] != "/"

            destpath = os.path.join(dest, subpath)

            if info.is_dir():
                os.makedirs(destpath, exist_ok=True)
            elif stat.S_ISLNK(info.external_attr >> 16):
                link = self.pkg.open(info.filename).read()
                if os.path.lexists(destpath):
                    os.unlink(destpath)
                os.symlink(link, destpath)
            else:
                self._extract_file(name, destpath)


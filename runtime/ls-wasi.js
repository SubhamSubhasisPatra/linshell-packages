// [r3-L4] LinShell WASI preview1 -> JS kernel worker core.
// Runs standard wasm32-wasip1 modules (both user-compiled executables and LLVM/Clang)
// as ordinary LinShell processes speaking the js-kernel.js worker protocol.
// Uses a small shared IPC WebAssembly.Memory (4 MiB) to exchange syscall blocks and
// I/O buffers with js-kernel.js, while each WASI module keeps its own linear memory.

'use strict';

self.LSW = { pid: 0, ppid: 0 };
Error.stackTraceLimit = 40;

const LSW_TRAP = (why) => {
  if (!LSW.pid || LSW.exited || LSW.execed) return;
  if (why === 'unwind' || (why && why.name === 'WasiExit')) return;
  if (LSW.thrTrap) return LSW.thrTrap(why); // [k7-L1] a thread's trap is reported by ls-wasi-threads.js
  console.error('[ls-wasi] ' + (LSW.prog || '') + ' pid ' + LSW.pid + ' trapped: ' +
    String((why && why.stack) || why).replace(/\n/g, ' | '));
  const p = LSW.pid;
  if (LSW.shm) { try { LSW.shm.sync(); } catch (e) { } } // [k8-sys] stores made before the crash reach the file, as on Linux
  LSW.exited = true;
  self.lsTrapped = null;
  postMessage({ cmd: 'lsTrap', ecvPid: p });
};
self.lsTrapped = () => LSW_TRAP('trap');
self.addEventListener('unhandledrejection', (e) => LSW_TRAP(e.reason));
self.addEventListener('error', (e) => LSW_TRAP(e.error || e.message));

class WasiExit extends Error {
  constructor(code) {
    super('WasiExit(' + code + ')');
    this.name = 'WasiExit';
    this.code = code | 0;
  }
}

// IPC shared memory layout (4 MiB = 64 pages = 4,194,304 bytes):
//   0x000000..0x000FFF: sysRun header (spHead32 = 16 -> offset 64)
//   0x001000..0x04FFFF: execveArgsCopy buffers (startup only), then scratch structs:
//     0x001000: STAT_SCRATCH  (128 B)
//     0x001100: IOV_SCRATCH   (64 B)
//     0x001140: PNUM_SCRATCH  (16 B)
//     0x001150: NEWOFF_SCRATCH(16 B)
//     0x001160: VARARGS_SCR   (16 B)
//     0x001170: TIMES_SCRATCH (32 B)
//     0x001190: FDSTAT_SCR    (32 B)
//     0x001200: PATH1_SCR     (4096 B)
//     0x002200: PATH2_SCR     (4096 B)
//     0x004000: DENTS_SCR     (16384 B)
//   0x080000..0x3FFFFF: DATA_BASE (3.5 MiB bulk I/O transfer buffer)
const SYS_HEAD32 = 16;
// [k7-L1] the scratch addresses are `let`: a thread worker moves them into its own part of the IPC memory (ls-wasi-threads.js)
let STAT_SCR = 0x1000;
let IOV_SCR = 0x1100;
let PNUM_SCR = 0x1140;
let NEWOFF_SCR = 0x1150;
let VARARGS_SCR = 0x1160;
let TIMES_SCR = 0x1170;
let FDSTAT_SCR = 0x1190;
let PATH1_SCR = 0x1200;
let PATH2_SCR = 0x2200;
let DENTS_SCR = 0x4000;
const DENTS_CAP = 16384;
let DATA_BASE = 0x80000;

const _enc = new TextEncoder();
const _dec = new TextDecoder();
let _sleepCell = null;

function ipcViews() {
  const buf = LSW.ipcMem.buffer;
  if (LSW._buf !== buf) {
    LSW._buf = buf;
    LSW.H32 = new Int32Array(buf);
    LSW.HU32 = new Uint32Array(buf);
    LSW.HU8 = new Uint8Array(buf);
    LSW.H64 = new BigInt64Array(buf);
    LSW.HU64 = new BigUint64Array(buf);
    LSW.DV = new DataView(buf);
    LSW.DATA_CAP = (LSW.dataEnd || buf.byteLength) - DATA_BASE; // [k7-L1] dataEnd: set by ls-wasi-threads.js
  }
}

function lswSys(sysNum, ...args) { // [k8-sys] shared mappings are brought up to date around each call (ls-wasi-mman.js; null without any)
  if (!LSW.shmTick) return lswSys0(sysNum, ...args);
  LSW.shmTick(0, sysNum, args[0]);
  const r = lswSys0(sysNum, ...args);
  if (LSW.shmTick) LSW.shmTick(1, sysNum, 0);
  return r;
}
function lswSys0(sysNum, ...args) { // [k8-sys] was lswSys
  if (LSW.thrSys) return LSW.thrSys(sysNum, args); // [k7-L1] in a thread worker: own header, own tid
  ipcViews();
  const H = LSW.H32;
  if (Atomics.load(H, 0) === 0xDEAD) throw new WasiExit(143); // [r3-L4] killed by kernel
  const h = SYS_HEAD32;
  if (LSW.memPages) H[8] = LSW.memPages(); // [k8-mem] the size of the program's memory, for ps, free and the OOM killer
  H[h] = sysNum;
  H[h + 1] = args.length;
  for (let i = 0; i < args.length; i++) H[h + 2 + i] = args[i] | 0;
  const rvalI = h + 2 + args.length;
  const waitI = rvalI + 1;
  Atomics.store(H, waitI, 0);
  if (Atomics.load(H, 0) === 0xDEAD) throw new WasiExit(143); // [r3-L4]
  postMessage({ cmd: 'sysRun', ecvPid: LSW.pid, spHead32: h, tid: 0 });
  Atomics.wait(H, waitI, 0);
  while (Atomics.load(H, waitI) === 0 && Atomics.load(H, 0) !== 0xDEAD) Atomics.wait(H, waitI, 0); // [r6-L24] re-check: a late notify can wake early
  if (Atomics.load(H, 0) === 0xDEAD) throw new WasiExit(143); // [r3-L4]
  return H[rvalI];
}

function lswPtyWait() {
  const v = new Int32Array(LSW.PTY_AtomicBuffer);
  Atomics.store(v, 0, -1);
  postMessage({ cmd: 'PTY_ReadableCheck', ecvPid: LSW.pid });
  while (Atomics.load(v, 0) === -1) Atomics.wait(v, 0, -1); // [r6-L24]
  return Atomics.load(v, 0); // 0 ready, 1 signal, 2 timeout
}

function lswWriteCStr(ptr, str, maxLen) {
  ipcViews();
  const bytes = _enc.encode(str);
  const n = Math.min(bytes.length, maxLen - 1);
  LSW.HU8.set(bytes.subarray(0, n), ptr);
  LSW.HU8[ptr + n] = 0;
  return n;
}

function lswReadCStr(ptr, maxLen) {
  ipcViews();
  const u8 = LSW.HU8;
  let end = ptr;
  const lim = ptr + maxLen;
  while (end < lim && u8[end] !== 0) end++;
  return _dec.decode(u8.slice(ptr, end));
}

function lswGetCwd() {
  const r = lswSys(17 /* ECV_GETCWD */, PATH1_SCR, 4096);
  if (r <= 0) return '/';
  return lswReadCStr(PATH1_SCR, 4096) || '/';
}

function lswWriteKernelFd(kfd, bytes) {
  ipcViews();
  let off = 0;
  while (off < bytes.length) {
    const chunk = Math.min(bytes.length - off, LSW.DATA_CAP);
    LSW.HU8.set(bytes.subarray(off, off + chunk), DATA_BASE);
    LSW.HU32[IOV_SCR >> 2] = DATA_BASE;
    LSW.HU32[(IOV_SCR + 4) >> 2] = chunk;
    const r = lswSys(64 /* ECV_WRITE */, kfd, IOV_SCR, 1, PNUM_SCR);
    if (r === 64 /* W_EPIPE */) throw new WasiExit(141); // [r3-L4] default SIGPIPE termination
    if (r !== 0) return r;
    const n = LSW.HU32[PNUM_SCR >> 2];
    if (n <= 0) break;
    off += n;
  }
  return 0;
}

function lswChmod(path, mode) {
  lswWriteCStr(PATH1_SCR, path, 4096);
  return lswSys(10008 /* ECV_CHMOD */, PATH1_SCR, mode);
}

function lswUnlink(path) {
  lswWriteCStr(PATH1_SCR, path, 4096);
  return lswSys(35 /* ECV_UNLINKAT */, -100, PATH1_SCR, 0);
}

function lswMkdir(path, mode) {
  lswWriteCStr(PATH1_SCR, path, 4096);
  return lswSys(34 /* ECV_MKDIRAT */, -100, PATH1_SCR, mode || 0o755);
}

function lswExit(code) {
  if (LSW.exited) return;
  LSW.exited = true;
  ipcViews();
  if (Atomics.load(LSW.H32, 0) === 0xDEAD) return; // [r3-L4] already hardKilled
  code = code | 0;
  if (LSW.parMonitor) {
    const pm = new Int32Array(LSW.parMonitor);
    while (Atomics.compareExchange(pm, 0, 0, 1) !== 0) {
      if (Atomics.load(LSW.H32, 0) === 0xDEAD) return; // [r3-L4]
      Atomics.wait(pm, 0, 1, 5);
    }
    try {
      if (Atomics.load(LSW.H32, 0) === 0xDEAD) return; // [r3-L4]
      lswSys(93 /* ECV_EXIT */, LSW.pid, code);
    } finally {
      Atomics.store(pm, 0, 0);
      Atomics.notify(pm, 0);
    }
  } else {
    lswSys(93 /* ECV_EXIT */, LSW.pid, code);
  }
  postMessage({ cmd: 'exitSuccess', workerId: LSW.workerId, ecvPid: LSW.pid });
}

function lswFetchArgsEnv(processType) {
  ipcViews();
  const ARG_BYTES = 131072, ENV_BYTES = 65536, PTR_SLOTS = 4096;
  const argvP = 0x1000;
  const envpP = argvP + PTR_SLOTS * 4;       // 0x5000
  const argc0 = envpP + PTR_SLOTS * 4;       // 0x9000
  const envc0 = argc0 + ARG_BYTES;           // 0x29000
  const pids = envc0 + ENV_BYTES;            // 0x39000
  LSW.HU8.fill(0, argvP, pids + 16);
  LSW.H32[argc0 >> 2] = 0x3141534c; // "LSA1"
  LSW.H32[(argc0 >> 2) + 1] = ARG_BYTES;
  LSW.H32[(argc0 >> 2) + 2] = ENV_BYTES;
  LSW.H32[(argc0 >> 2) + 3] = PTR_SLOTS;
  let argc = 0;
  if (processType === 'execved') {
    const v = new Int32Array(LSW.execveBuf);
    postMessage({ cmd: 'execveArgsCopy', argvP, envpP, argvContentP: argc0, envpContentP: envc0, ecvPidsP: pids });
    while (Atomics.load(v, 0) !== 3) Atomics.wait(v, 0, Atomics.load(v, 0));
    argc = Atomics.load(v, 1);
    LSW.ppid = LSW.H32[(pids >> 2) + 1];
  }
  const cbytes = (p) => {
    let e = p;
    while (LSW.HU8[e]) e++;
    return LSW.HU8.slice(p, e);
  };
  const args = [];
  for (let i = 0; i < argc; i++) args.push(_dec.decode(cbytes(LSW.H32[(argvP >> 2) + i])));
  const envBytes = [];
  for (let i = 0; i < PTR_SLOTS && LSW.H32[(envpP >> 2) + i]; i++) {
    envBytes.push(cbytes(LSW.H32[(envpP >> 2) + i]));
  }
  return { args, envBytes };
}

// Run one WASI preview1 module instance synchronously against LinShell's JS kernel.
// opts: { captureStdout?: (u8) => void, captureStderr?: (u8) => void }
function lswRunWasi(wasmModule, args, envBytes, opts = {}) {
  const argBytes = args.map((s) => _enc.encode(s));
  const ALL_RIGHTS = 0x1fffffffn;
  const lswt = opts.lswt || null; // [k7-L1] set for a threaded program only (ls-wasi-threads.js)
  const wasiFds = lswt ? lswt.fds : new Map([ // [k7-L1] threads share one table
    [0, { kfd: 0 }],
    [1, { kfd: 1 }],
    [2, { kfd: 2 }],
    [3, { kfd: -1, preopen: '/', path: '/', isDir: true }],
  ]);
  const allocWfd = () => {
    if (lswt) return wasiFds.alloc(); // [k7-L1]
    let fd = 4;
    while (wasiFds.has(fd)) fd++;
    return fd;
  };

  let mem = null;
  let _wbuf = null, _wu8 = null, _wdv = null;
  const wv = () => {
    const b = mem.buffer;
    if (_wbuf !== b) {
      _wbuf = b;
      _wu8 = new Uint8Array(b);
      _wdv = new DataView(b);
    }
  };
  const readWasiStr = (ptr, len) => {
    wv();
    return _dec.decode(lswt ? _wu8.slice(ptr, ptr + len) : _wu8.subarray(ptr, ptr + len)); // [k7-L1] TextDecoder takes no shared memory
  };

  const resolveAt = (dirfd, relPath) => {
    const ent = wasiFds.get(dirfd);
    if (!ent) return null;
    if (ent.preopen === '/') {
      let full;
      if (relPath === '' || relPath === '.') full = '/';
      else if (relPath.startsWith('/')) full = relPath;
      else full = '/' + relPath;
      return { kDirfd: -100, path: full };
    }
    if (ent.kfd < 0) return null;
    return { kDirfd: ent.kfd, path: relPath === '' ? '.' : relPath };
  };

  const modeToFiletype = (mode) => {
    const t = mode & 0o170000;
    if (t === 0o040000) return 3; // DIRECTORY
    if (t === 0o100000) return 4; // REGULAR_FILE
    if (t === 0o120000) return 7; // SYMBOLIC_LINK
    if (t === 0o020000) return 2; // CHARACTER_DEVICE
    if (t === 0o060000) return 1; // BLOCK_DEVICE
    if (t === 0o010000) return 6; // FIFO -> SOCKET_STREAM
    return 0;
  };

  const copyStatToWasi = (bufPtr) => {
    ipcViews();
    wv();
    const s = STAT_SCR;
    const dev = BigInt(LSW.HU32[s >> 2]);
    const mode = LSW.H32[(s + 4) >> 2];
    const nlink = BigInt(LSW.HU32[(s + 8) >> 2]);
    const size = LSW.HU64[(s + 24) >> 3];
    const atim = LSW.H64[(s + 40) >> 3] * 1000000000n + BigInt(LSW.HU32[(s + 48) >> 2]);
    const mtim = LSW.H64[(s + 56) >> 3] * 1000000000n + BigInt(LSW.HU32[(s + 64) >> 2]);
    const ctim = LSW.H64[(s + 72) >> 3] * 1000000000n + BigInt(LSW.HU32[(s + 80) >> 2]);
    const ino = LSW.HU64[(s + 88) >> 3];
    _wu8.fill(0, bufPtr, bufPtr + 64);
    _wdv.setBigUint64(bufPtr + 0, dev, true);
    _wdv.setBigUint64(bufPtr + 8, ino, true);
    _wu8[bufPtr + 16] = modeToFiletype(mode);
    _wdv.setBigUint64(bufPtr + 24, nlink, true);
    _wdv.setBigUint64(bufPtr + 32, size, true);
    _wdv.setBigUint64(bufPtr + 40, atim < 0n ? 0n : atim, true);
    _wdv.setBigUint64(bufPtr + 48, mtim < 0n ? 0n : mtim, true);
    _wdv.setBigUint64(bufPtr + 56, ctim < 0n ? 0n : ctim, true);
  };

  const writeTimesScratch = (atim, mtim, fstFlags) => {
    ipcViews();
    const UTIME_NOW = 1073741823;
    const UTIME_OMIT = 1073741822;
    const setOne = (off, val, setBit, nowBit) => {
      if (fstFlags & nowBit) {
        LSW.H64[off >> 3] = 0n;
        LSW.H32[(off + 8) >> 2] = UTIME_NOW;
      } else if (fstFlags & setBit) {
        LSW.H64[off >> 3] = val / 1000000000n;
        LSW.H32[(off + 8) >> 2] = Number(val % 1000000000n);
      } else {
        LSW.H64[off >> 3] = 0n;
        LSW.H32[(off + 8) >> 2] = UTIME_OMIT;
      }
    };
    setOne(TIMES_SCR, atim, 1, 2);
    setOne(TIMES_SCR + 16, mtim, 4, 8);
  };

  const readDirAll = (ent) => {
    let kfd = ent.kfd;
    let tempFd = -1;
    if (ent.preopen === '/') {
      lswWriteCStr(PATH1_SCR, '/', 4096);
      tempFd = lswSys(56 /* ECV_OPENAT */, -100, PATH1_SCR, 0o200000 /* O_DIRECTORY */, 0);
      if (tempFd < 0) return { err: -tempFd };
      kfd = tempFd;
    } else {
      lswSys(62 /* ECV_LSEEK */, kfd, 0, 0, NEWOFF_SCR);
    }
    const entries = [];
    try {
      for (;;) {
        const n = lswSys(61 /* ECV_GETDENTS */, kfd, DENTS_SCR, DENTS_CAP);
        if (n < 0) return { err: -n };
        if (n === 0) break;
        ipcViews();
        for (let pos = 0; pos + 280 <= n; pos += 280) {
          const ino = LSW.HU64[(DENTS_SCR + pos) >> 3];
          const dt = LSW.HU8[DENTS_SCR + pos + 18];
          const ftype = dt === 4 ? 3 : dt === 8 ? 4 : dt === 10 ? 7 : dt === 2 ? 2 : 0;
          let end = DENTS_SCR + pos + 19;
          const lim = DENTS_SCR + pos + 275;
          while (end < lim && LSW.HU8[end] !== 0) end++;
          const nameBytes = LSW.HU8.slice(DENTS_SCR + pos + 19, end);
          entries.push({ ino, ftype, nameBytes });
        }
      }
    } finally {
      if (tempFd >= 0) lswSys(57 /* ECV_CLOSE */, tempFd);
    }
    return { entries };
  };

  const wasi = {
    args_sizes_get(argcPtr, argvBufSizePtr) {
      wv();
      let total = 0;
      for (const b of argBytes) total += b.length + 1;
      _wdv.setUint32(argcPtr, argBytes.length, true);
      _wdv.setUint32(argvBufSizePtr, total, true);
      return 0;
    },
    args_get(argvPtr, argvBufPtr) {
      wv();
      let off = argvBufPtr;
      for (let i = 0; i < argBytes.length; i++) {
        _wdv.setUint32(argvPtr + i * 4, off, true);
        _wu8.set(argBytes[i], off);
        _wu8[off + argBytes[i].length] = 0;
        off += argBytes[i].length + 1;
      }
      return 0;
    },
    environ_sizes_get(countPtr, bufSizePtr) {
      wv();
      let total = 0;
      for (const b of envBytes) total += b.length + 1;
      _wdv.setUint32(countPtr, envBytes.length, true);
      _wdv.setUint32(bufSizePtr, total, true);
      return 0;
    },
    environ_get(envPtr, envBufPtr) {
      wv();
      let off = envBufPtr;
      for (let i = 0; i < envBytes.length; i++) {
        _wdv.setUint32(envPtr + i * 4, off, true);
        _wu8.set(envBytes[i], off);
        _wu8[off + envBytes[i].length] = 0;
        off += envBytes[i].length + 1;
      }
      return 0;
    },
    clock_res_get(id, resPtr) {
      wv();
      _wdv.setBigUint64(resPtr, id === 0 ? 1000000n : 1000n, true);
      return 0;
    },
    clock_time_get(id, precision, timePtr) {
      wv();
      const ns = id === 0
        ? BigInt(Date.now()) * 1000000n
        : BigInt(Math.round(performance.now() * 1e6));
      _wdv.setBigUint64(timePtr, ns, true);
      return 0;
    },
    random_get(bufPtr, bufLen) {
      wv();
      const tmp = new Uint8Array(bufLen);
      for (let o = 0; o < bufLen; o += 65536) {
        crypto.getRandomValues(tmp.subarray(o, Math.min(bufLen, o + 65536)));
      }
      _wu8.set(tmp, bufPtr);
      return 0;
    },
    sched_yield() { return 0; },
    proc_exit(code) { throw new WasiExit(code | 0); },
    proc_raise(sig) { throw new WasiExit(128 + (sig & 127)); },

    fd_prestat_get(fd, bufPtr) {
      const ent = wasiFds.get(fd);
      if (!ent || !ent.preopen) return 8; // EBADF
      wv();
      _wu8[bufPtr] = 0; // PREOPENTYPE_DIR
      _wdv.setUint32(bufPtr + 4, _enc.encode(ent.preopen).length, true);
      return 0;
    },
    fd_prestat_dir_name(fd, pathPtr, pathLen) {
      const ent = wasiFds.get(fd);
      if (!ent || !ent.preopen) return 8;
      wv();
      const b = _enc.encode(ent.preopen);
      _wu8.set(b.subarray(0, pathLen), pathPtr);
      return 0;
    },
    fd_close(fd) {
      const ent = wasiFds.get(fd);
      if (!ent) return 8;
      wasiFds.delete(fd);
      if (ent.kfd < 0) return 0;
      return lswSys(57 /* ECV_CLOSE */, ent.kfd);
    },
    fd_fdstat_get(fd, bufPtr) {
      const ent = wasiFds.get(fd);
      if (!ent) return 8;
      wv();
      if (ent.preopen) {
        _wu8.fill(0, bufPtr, bufPtr + 24);
        _wu8[bufPtr] = 3; // DIRECTORY
        _wdv.setBigUint64(bufPtr + 8, ALL_RIGHTS, true);
        _wdv.setBigUint64(bufPtr + 16, ALL_RIGHTS, true);
        return 0;
      }
      const r = lswSys(10009 /* ECV_FD_FDSTAT_GET */, ent.kfd, FDSTAT_SCR);
      if (r !== 0) return r;
      ipcViews();
      _wu8.fill(0, bufPtr, bufPtr + 24);
      _wu8[bufPtr] = LSW.HU8[FDSTAT_SCR];
      _wdv.setUint16(bufPtr + 2, LSW.DV.getUint16(FDSTAT_SCR + 2, true), true);
      // [k8-sys] wasi-libc's isatty() is: a character device without the rights seek (4) and tell (32). It was never true, so
      // stdout was not line buffered on the terminal. 21509 (TCGETA) only asks whether it is one and writes nothing.
      const lsTty = _wu8[bufPtr] === 2 && lswSys(29 /* ioctl */, ent.kfd, 21509, 0) === 0;
      _wdv.setBigUint64(bufPtr + 8, lsTty ? ALL_RIGHTS & ~36n : ALL_RIGHTS, true);
      _wdv.setBigUint64(bufPtr + 16, ALL_RIGHTS, true);
      return 0;
    },
    fd_fdstat_set_flags(fd, flags) {
      const ent = wasiFds.get(fd);
      if (!ent || ent.kfd < 0) return 8;
      if (flags & 0x100) ent.noSig = true; // [go-net] LinShell bit: writing to a pipe without a reader is EPIPE, not SIGPIPE
      let kflags = 0;
      if (flags & 1) kflags |= 0o2000; // O_APPEND
      if (flags & 4) kflags |= 0o4000; // O_NONBLOCK
      ipcViews();
      LSW.H32[VARARGS_SCR >> 2] = kflags;
      const r = lswSys(25 /* ECV_FCNTL */, ent.kfd, 4 /* F_SETFL */, VARARGS_SCR);
      return r < 0 ? -r : 0;
    },
    fd_fdstat_set_rights() { return 0; },
    fd_advise() { return 0; },
    fd_allocate(fd, offset, len) {
      const ent = wasiFds.get(fd);
      if (!ent || ent.kfd < 0) return 8;
      const end = Number(offset + len);
      const r = lswSys(80 /* ECV_NEWFSTAT */, ent.kfd, STAT_SCR);
      if (r < 0) return -r;
      ipcViews();
      const cur = Number(LSW.HU64[(STAT_SCR + 24) >> 3]);
      if (end > cur) {
        const r2 = lswSys(46 /* ECV_FTRUNCATE */, ent.kfd, end);
        if (r2 < 0) return -r2;
      }
      return 0;
    },
    fd_sync(fd) {
      const ent = wasiFds.get(fd);
      if (!ent) return 8;
      if (ent.kfd < 0) return 0;
      const r = lswSys(83 /* ECV_FDATASYNC */, ent.kfd);
      return r < 0 ? -r : 0;
    },
    fd_datasync(fd) { return wasi.fd_sync(fd); },
    fd_renumber(from, to) {
      const ent = wasiFds.get(from);
      if (!ent) return 8;
      const old = wasiFds.get(to);
      if (old && old.kfd >= 0) lswSys(57, old.kfd);
      wasiFds.set(to, ent);
      wasiFds.delete(from);
      return 0;
    },
    fd_seek(fd, offset, whence, newOffPtr) {
      const ent = wasiFds.get(fd);
      if (!ent || ent.kfd < 0) return 8;
      const r = lswSys(62 /* ECV_LSEEK */, ent.kfd, Number(offset), whence, NEWOFF_SCR);
      if (r !== 0) return r;
      ipcViews();
      wv();
      _wdv.setBigUint64(newOffPtr, LSW.HU64[NEWOFF_SCR >> 3], true);
      return 0;
    },
    fd_tell(fd, newOffPtr) {
      return wasi.fd_seek(fd, 0n, 1, newOffPtr);
    },
    fd_read(fd, iovs, iovsLen, nreadPtr) {
      const ent = wasiFds.get(fd);
      if (!ent || ent.kfd < 0) return 8;
      ipcViews();
      wv();
      let totalReq = 0;
      const vecs = [];
      for (let i = 0; i < iovsLen; i++) {
        const p = _wdv.getUint32(iovs + i * 8, true);
        const l = _wdv.getUint32(iovs + i * 8 + 4, true);
        const take = Math.min(l, LSW.DATA_CAP - totalReq);
        if (take > 0) { vecs.push([p, take]); totalReq += take; }
        if (totalReq >= LSW.DATA_CAP) break;
      }
      if (totalReq === 0) {
        _wdv.setUint32(nreadPtr, 0, true);
        return 0;
      }
      LSW.HU32[IOV_SCR >> 2] = DATA_BASE;
      LSW.HU32[(IOV_SCR + 4) >> 2] = totalReq;
      let r = lswSys(63 /* ECV_READ */, ent.kfd, IOV_SCR, 1, PNUM_SCR);
      while (r === 1006) {
        const t = lswPtyWait();
        if (t === 0) r = lswSys(63, ent.kfd, IOV_SCR, 1, PNUM_SCR);
        else if (t === 1) return 27; // EINTR
        else { wv(); _wdv.setUint32(nreadPtr, 0, true); return 0; }
      }
      if (r !== 0) return r;
      ipcViews();
      wv();
      const got = LSW.HU32[PNUM_SCR >> 2];
      let off = 0;
      for (const [p, l] of vecs) {
        const n = Math.min(l, got - off);
        if (n <= 0) break;
        _wu8.set(LSW.HU8.subarray(DATA_BASE + off, DATA_BASE + off + n), p);
        off += n;
      }
      _wdv.setUint32(nreadPtr, got, true);
      return 0;
    },
    fd_pread(fd, iovs, iovsLen, offset, nreadPtr) {
      const ent = wasiFds.get(fd);
      if (!ent || ent.kfd < 0) return 8;
      ipcViews();
      wv();
      let totalReq = 0;
      const vecs = [];
      for (let i = 0; i < iovsLen; i++) {
        const p = _wdv.getUint32(iovs + i * 8, true);
        const l = _wdv.getUint32(iovs + i * 8 + 4, true);
        const take = Math.min(l, LSW.DATA_CAP - totalReq);
        if (take > 0) { vecs.push([p, take]); totalReq += take; }
        if (totalReq >= LSW.DATA_CAP) break;
      }
      if (totalReq === 0) {
        _wdv.setUint32(nreadPtr, 0, true);
        return 0;
      }
      LSW.HU32[IOV_SCR >> 2] = DATA_BASE;
      LSW.HU32[(IOV_SCR + 4) >> 2] = totalReq;
      const r = lswSys(67 /* ECV_PREAD */, ent.kfd, IOV_SCR, 1, Number(offset), PNUM_SCR);
      if (r !== 0) return r;
      ipcViews();
      wv();
      const got = LSW.HU32[PNUM_SCR >> 2];
      let off = 0;
      for (const [p, l] of vecs) {
        const n = Math.min(l, got - off);
        if (n <= 0) break;
        _wu8.set(LSW.HU8.subarray(DATA_BASE + off, DATA_BASE + off + n), p);
        off += n;
      }
      _wdv.setUint32(nreadPtr, got, true);
      return 0;
    },
    fd_write(fd, iovs, iovsLen, nwrittenPtr) {
      wv();
      if ((fd === 1 && opts.captureStdout) || (fd === 2 && opts.captureStderr)) {
        const cb = fd === 1 ? opts.captureStdout : opts.captureStderr;
        let tot = 0;
        for (let i = 0; i < iovsLen; i++) {
          const p = _wdv.getUint32(iovs + i * 8, true);
          const l = _wdv.getUint32(iovs + i * 8 + 4, true);
          if (l > 0) cb(_wu8.slice(p, p + l));
          tot += l;
        }
        _wdv.setUint32(nwrittenPtr, tot, true);
        return 0;
      }
      const ent = wasiFds.get(fd);
      if (!ent || ent.kfd < 0) return 8;
      ipcViews();
      if (ent.noSig && !ent.sock) { // [go-net] the kernel sends SIGPIPE itself, so ask first whether the reader is gone
        LSW.H32[DENTS_SCR >> 2] = ent.kfd; LSW.H32[(DENTS_SCR >> 2) + 1] = 4 /* POLLOUT */;
        if (lswSys(10003 /* poll scan */, DENTS_SCR, 1, 0, 0) > 0 && ((LSW.H32[(DENTS_SCR >> 2) + 1] >>> 16) & 8)) return 64;
        wv();
      }
      let totalWritten = 0;
      for (let i = 0; i < iovsLen; i++) {
        const p = _wdv.getUint32(iovs + i * 8, true);
        const l = _wdv.getUint32(iovs + i * 8 + 4, true);
        let off = 0;
        while (off < l) {
          const chunk = Math.min(l - off, LSW.DATA_CAP);
          LSW.HU8.set(_wu8.subarray(p + off, p + off + chunk), DATA_BASE);
          LSW.HU32[IOV_SCR >> 2] = DATA_BASE;
          LSW.HU32[(IOV_SCR + 4) >> 2] = chunk;
          const r = lswSys(64 /* ECV_WRITE */, ent.kfd, IOV_SCR, 1, PNUM_SCR);
          if (r === 64 /* W_EPIPE */ && !ent.sock) /* [go-net] !ent.sock: a socket gives EPIPE */ throw new WasiExit(141); // [r3-L4] default SIGPIPE termination
          if (r !== 0) {
            if (totalWritten > 0) {
              wv();
              _wdv.setUint32(nwrittenPtr, totalWritten, true);
              return 0;
            }
            return r;
          }
          const n = LSW.HU32[PNUM_SCR >> 2];
          totalWritten += n;
          off += n;
          if (n < chunk) {
            wv();
            _wdv.setUint32(nwrittenPtr, totalWritten, true);
            return 0;
          }
        }
      }
      wv();
      _wdv.setUint32(nwrittenPtr, totalWritten, true);
      return 0;
    },
    fd_pwrite(fd, iovs, iovsLen, offset, nwrittenPtr) {
      const ent = wasiFds.get(fd);
      if (!ent || ent.kfd < 0) return 8;
      ipcViews();
      wv();
      let curOff = Number(offset);
      let totalWritten = 0;
      for (let i = 0; i < iovsLen; i++) {
        const p = _wdv.getUint32(iovs + i * 8, true);
        const l = _wdv.getUint32(iovs + i * 8 + 4, true);
        let off = 0;
        while (off < l) {
          const chunk = Math.min(l - off, LSW.DATA_CAP);
          LSW.HU8.set(_wu8.subarray(p + off, p + off + chunk), DATA_BASE);
          LSW.HU32[IOV_SCR >> 2] = DATA_BASE;
          LSW.HU32[(IOV_SCR + 4) >> 2] = chunk;
          const r = lswSys(68 /* ECV_PWRITE */, ent.kfd, IOV_SCR, 1, curOff, PNUM_SCR);
          if (r !== 0) return r;
          const n = LSW.HU32[PNUM_SCR >> 2];
          totalWritten += n;
          curOff += n;
          off += n;
          if (n < chunk) break;
        }
      }
      wv();
      _wdv.setUint32(nwrittenPtr, totalWritten, true);
      return 0;
    },
    fd_filestat_get(fd, bufPtr) {
      const ent = wasiFds.get(fd);
      if (!ent) return 8;
      let r;
      if (ent.preopen) {
        lswWriteCStr(PATH1_SCR, '/', 4096);
        r = lswSys(79 /* ECV_NEWFSTATAT */, -100, PATH1_SCR, STAT_SCR, 0);
      } else {
        r = lswSys(80 /* ECV_NEWFSTAT */, ent.kfd, STAT_SCR);
      }
      if (r < 0) return -r;
      copyStatToWasi(bufPtr);
      return 0;
    },
    fd_filestat_set_size(fd, size) {
      const ent = wasiFds.get(fd);
      if (!ent || ent.kfd < 0) return 8;
      const r = lswSys(46 /* ECV_FTRUNCATE */, ent.kfd, Number(size));
      return r < 0 ? -r : 0;
    },
    fd_filestat_set_times(fd, atim, mtim, fstFlags) {
      const ent = wasiFds.get(fd);
      if (!ent) return 8;
      if (!ent.path) return 0;
      lswWriteCStr(PATH1_SCR, ent.path, 4096);
      writeTimesScratch(atim, mtim, fstFlags);
      const r = lswSys(88 /* ECV_UTIMENSAT */, -100, PATH1_SCR, TIMES_SCR, 0);
      return r < 0 ? -r : 0;
    },
    fd_readdir(fd, bufPtr, bufLen, cookie, bufUsedPtr) {
      const ent = wasiFds.get(fd);
      if (!ent) return 8;
      if (cookie === 0n || !ent.dirEntries) {
        const res = readDirAll(ent);
        if (res.err) return res.err;
        ent.dirEntries = res.entries;
      }
      wv();
      let pos = 0;
      const start = Number(cookie);
      for (let i = start; i < ent.dirEntries.length; i++) {
        const e = ent.dirEntries[i];
        const hdrLen = 24;
        if (pos + hdrLen > bufLen) {
          pos = bufLen;
          break;
        }
        _wdv.setBigUint64(bufPtr + pos + 0, BigInt(i + 1), true);
        _wdv.setBigUint64(bufPtr + pos + 8, e.ino, true);
        _wdv.setUint32(bufPtr + pos + 16, e.nameBytes.length, true);
        _wu8[bufPtr + pos + 20] = e.ftype;
        _wu8[bufPtr + pos + 21] = 0;
        _wu8[bufPtr + pos + 22] = 0;
        _wu8[bufPtr + pos + 23] = 0;
        pos += hdrLen;
        const copyLen = Math.min(e.nameBytes.length, bufLen - pos);
        _wu8.set(e.nameBytes.subarray(0, copyLen), bufPtr + pos);
        pos += copyLen;
        if (copyLen < e.nameBytes.length) break;
      }
      _wdv.setUint32(bufUsedPtr, pos, true);
      return 0;
    },

    path_open(dirfd, dirflags, pathPtr, pathLen, oflags, rightsBase, rightsInh, fdflags, openedFdPtr) {
      const rel = readWasiStr(pathPtr, pathLen);
      const res = resolveAt(dirfd, rel);
      if (!res) return 8;
      let kflags = 0;
      const isDir = (oflags & 2) !== 0;
      const wantRead = (rightsBase & 2n) !== 0n;
      const wantWrite = (rightsBase & 64n) !== 0n || (oflags & (1 | 8)) !== 0;
      if (isDir) kflags |= 0 | 0o200000; // O_RDONLY | O_DIRECTORY
      else if (wantRead && wantWrite) kflags |= 2; // O_RDWR
      else if (wantWrite) kflags |= 1; // O_WRONLY
      else kflags |= 0; // O_RDONLY
      if (oflags & 1) kflags |= 0o100;   // O_CREAT
      if (oflags & 4) kflags |= 0o200;   // O_EXCL
      if (oflags & 8) kflags |= 0o1000;  // O_TRUNC
      if (fdflags & 1) kflags |= 0o2000; // O_APPEND
      if (fdflags & 4) kflags |= 0o4000; // O_NONBLOCK
      if (!(dirflags & 1)) kflags |= 0o400000; // O_NOFOLLOW
      lswWriteCStr(PATH1_SCR, res.path, 4096);
      ipcViews();
      LSW.H32[VARARGS_SCR >> 2] = 0o666;
      const kfd = lswSys(56 /* ECV_OPENAT */, res.kDirfd, PATH1_SCR, kflags, VARARGS_SCR);
      if (kfd < 0) return -kfd;
      const wfd = allocWfd();
      const storedPath = res.kDirfd === -100 ? res.path : null;
      wasiFds.set(wfd, { kfd, path: storedPath, isDir });
      wv();
      _wdv.setUint32(openedFdPtr, wfd, true);
      return 0;
    },
    path_filestat_get(dirfd, flags, pathPtr, pathLen, bufPtr) {
      const rel = readWasiStr(pathPtr, pathLen);
      const res = resolveAt(dirfd, rel);
      if (!res) return 8;
      lswWriteCStr(PATH1_SCR, res.path, 4096);
      const atFlags = (flags & 1) ? 0 : 256; // AT_SYMLINK_NOFOLLOW
      const r = lswSys(79 /* ECV_NEWFSTATAT */, res.kDirfd, PATH1_SCR, STAT_SCR, atFlags);
      if (r < 0) return -r;
      copyStatToWasi(bufPtr);
      return 0;
    },
    path_filestat_set_times(dirfd, flags, pathPtr, pathLen, atim, mtim, fstFlags) {
      const rel = readWasiStr(pathPtr, pathLen);
      const res = resolveAt(dirfd, rel);
      if (!res) return 8;
      lswWriteCStr(PATH1_SCR, res.path, 4096);
      if (fstFlags & 0x4000) { // [go-net] LinShell bit: chmod(path, atim). 0x4c53 = done; a runner without this answers 0
        const r = lswSys(10008 /* ECV_CHMOD */, PATH1_SCR, Number(atim) & 0o7777);
        return r < 0 ? -r : 0x4c53;
      }
      writeTimesScratch(atim, mtim, fstFlags);
      const atFlags = (flags & 1) ? 0 : 256;
      const r = lswSys(88 /* ECV_UTIMENSAT */, res.kDirfd, PATH1_SCR, TIMES_SCR, atFlags);
      return r < 0 ? -r : 0;
    },
    path_create_directory(dirfd, pathPtr, pathLen) {
      const res = resolveAt(dirfd, readWasiStr(pathPtr, pathLen));
      if (!res) return 8;
      lswWriteCStr(PATH1_SCR, res.path, 4096);
      const r = lswSys(34 /* ECV_MKDIRAT */, res.kDirfd, PATH1_SCR, 0o777);
      return r < 0 ? -r : 0;
    },
    path_unlink_file(dirfd, pathPtr, pathLen) {
      const res = resolveAt(dirfd, readWasiStr(pathPtr, pathLen));
      if (!res) return 8;
      lswWriteCStr(PATH1_SCR, res.path, 4096);
      const r = lswSys(35 /* ECV_UNLINKAT */, res.kDirfd, PATH1_SCR, 0);
      return r < 0 ? -r : 0;
    },
    path_remove_directory(dirfd, pathPtr, pathLen) {
      const res = resolveAt(dirfd, readWasiStr(pathPtr, pathLen));
      if (!res) return 8;
      lswWriteCStr(PATH1_SCR, res.path, 4096);
      const r = lswSys(35 /* ECV_UNLINKAT */, res.kDirfd, PATH1_SCR, 512 /* AT_REMOVEDIR */);
      return r < 0 ? -r : 0;
    },
    path_rename(oldDirfd, oldPtr, oldLen, newDirfd, newPtr, newLen) {
      const r1 = resolveAt(oldDirfd, readWasiStr(oldPtr, oldLen));
      const r2 = resolveAt(newDirfd, readWasiStr(newPtr, newLen));
      if (!r1 || !r2) return 8;
      lswWriteCStr(PATH1_SCR, r1.path, 4096);
      lswWriteCStr(PATH2_SCR, r2.path, 4096);
      const r = lswSys(38 /* ECV_RENAMEAT */, r1.kDirfd, PATH1_SCR, r2.kDirfd, PATH2_SCR);
      return r < 0 ? -r : 0;
    },
    path_symlink(oldPtr, oldLen, dirfd, newPtr, newLen) {
      const target = readWasiStr(oldPtr, oldLen);
      const r2 = resolveAt(dirfd, readWasiStr(newPtr, newLen));
      if (!r2) return 8;
      lswWriteCStr(PATH1_SCR, target, 4096);
      lswWriteCStr(PATH2_SCR, r2.path, 4096);
      const r = lswSys(36 /* ECV_SYMLINKAT */, PATH1_SCR, r2.kDirfd, PATH2_SCR);
      return r < 0 ? -r : 0;
    },
    path_readlink(dirfd, pathPtr, pathLen, bufPtr, bufLen, bufUsedPtr) {
      const res = resolveAt(dirfd, readWasiStr(pathPtr, pathLen));
      if (!res) return 8;
      ipcViews();
      lswWriteCStr(PATH1_SCR, res.path, 4096);
      const cap = Math.min(bufLen, LSW.DATA_CAP);
      const r = lswSys(78 /* ECV_READLINKAT */, res.kDirfd, PATH1_SCR, DATA_BASE, cap);
      if (r < 0) return -r;
      ipcViews();
      wv();
      _wu8.set(LSW.HU8.subarray(DATA_BASE, DATA_BASE + r), bufPtr);
      _wdv.setUint32(bufUsedPtr, r, true);
      return 0;
    },
    path_link(oldDirfd, oldFlags, oldPtr, oldLen, newDirfd, newPtr, newLen) {
      // Emulate hard link via copy (js-kernel MEMFS has no linkat)
      const r1 = resolveAt(oldDirfd, readWasiStr(oldPtr, oldLen));
      const r2 = resolveAt(newDirfd, readWasiStr(newPtr, newLen));
      if (!r1 || !r2) return 8;
      lswWriteCStr(PATH1_SCR, r1.path, 4096);
      const sfd = lswSys(56, r1.kDirfd, PATH1_SCR, 0, 0);
      if (sfd < 0) return -sfd;
      lswWriteCStr(PATH2_SCR, r2.path, 4096);
      ipcViews();
      LSW.H32[VARARGS_SCR >> 2] = 0o666;
      const dfd = lswSys(56, r2.kDirfd, PATH2_SCR, 0o1 | 0o100 | 0o1000, VARARGS_SCR);
      if (dfd < 0) { lswSys(57, sfd); return -dfd; }
      try {
        for (;;) {
          LSW.HU32[IOV_SCR >> 2] = DATA_BASE;
          LSW.HU32[(IOV_SCR + 4) >> 2] = LSW.DATA_CAP;
          const rr = lswSys(63, sfd, IOV_SCR, 1, PNUM_SCR);
          if (rr !== 0) return rr;
          const got = LSW.HU32[PNUM_SCR >> 2];
          if (got === 0) break;
          LSW.HU32[IOV_SCR >> 2] = DATA_BASE;
          LSW.HU32[(IOV_SCR + 4) >> 2] = got;
          const wr = lswSys(64, dfd, IOV_SCR, 1, PNUM_SCR);
          if (wr !== 0) return wr;
        }
      } finally {
        lswSys(57, sfd);
        lswSys(57, dfd);
      }
      return 0;
    },
    poll_oneoff(inPtr, outPtr, nsubs, neventsPtr) {
      wv();
      if (nsubs === 0) { _wdv.setUint32(neventsPtr, 0, true); return 0; }
      let minWaitMs = Infinity;
      const subs = [];
      for (let i = 0; i < nsubs; i++) {
        const base = inPtr + i * 48;
        const userdata = _wdv.getBigUint64(base, true);
        const tag = _wu8[base + 8]; // 0=clock, 1=fd_read, 2=fd_write
        if (tag === 0) {
          const clockId = _wdv.getUint32(base + 16, true);
          const timeout = _wdv.getBigUint64(base + 24, true);
          const flags = _wdv.getUint16(base + 40, true); // 1=ABSTIME
          let ms;
          if (clockId > 1) return 28; // [k8-sys] EINVAL: no waiting on a CPU-time clock
          if (flags & 1) {
            const nowNs = clockId === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.round(performance.now() * 1e6));
            ms = timeout > nowNs ? Number(timeout - nowNs) / 1e6 : 0; // [k8-sys] parts of a millisecond count: usleep(900) did not sleep
          } else {
            ms = Number(timeout) / 1e6; // [k8-sys]
          }
          if (ms < minWaitMs) minWaitMs = ms;
          subs.push({ userdata, tag, ms }); // [k8-sys] ms
        } else {
          subs.push({ userdata, tag, fd: _wdv.getUint32(base + 16, true) }); // [k8-sys] fd; was: minWaitMs = 0, "ready" at once
        }
      }
      // [k8-sys] poll() and select() really wait: the descriptors go through the kernel's poll scan with the shortest
      // timeout. They answered "ready" at once whatever the state, so a timeout on the terminal or a pipe never happened.
      if (subs.some((s) => s.tag !== 0)) {
        const evs = [], fdSubs = subs.filter((s) => s.tag !== 0);
        if (fdSubs.length > DENTS_CAP / 8) return 28;
        const scan = () => {
          ipcViews();
          fdSubs.forEach((s, i) => {
            const e = wasiFds.get(s.fd);
            s.bad = !e;
            LSW.H32[(DENTS_SCR >> 2) + 2 * i] = e ? e.kfd : -1; // a preopened folder (kfd -1) is skipped by the scan
            LSW.H32[(DENTS_SCR >> 2) + 2 * i + 1] = s.tag === 1 ? 1 /* POLLIN */ : 4 /* POLLOUT */;
          });
          const w = fdSubs.some((s) => s.bad) ? 0 : minWaitMs, inf = w === Infinity;
          return lswSys(10003 /* poll scan */, DENTS_SCR, fdSubs.length, inf ? -1 : Math.floor(w / 1000), inf ? 0 : Math.floor((w % 1000) * 1e6));
        };
        let r = scan();
        while (r === -1006) { const t = lswPtyWait(); if (t === 0) r = scan(); else r = t === 1 ? -27 : 0; }
        if (r < 0) return -r;
        ipcViews();
        fdSubs.forEach((s, i) => {
          const re = LSW.H32[(DENTS_SCR >> 2) + 2 * i + 1] >>> 16;
          if (s.bad || (re & 0x20)) evs.push({ ...s, err: 8 });
          else if (re) evs.push({ ...s, hup: re & 0x10 ? 1 : 0 });
        });
        if (!evs.length) for (const s of subs) if (s.tag === 0 && s.ms <= minWaitMs) evs.push(s);
        wv();
        evs.forEach((s, i) => {
          const out = outPtr + i * 32;
          _wu8.fill(0, out, out + 32);
          _wdv.setBigUint64(out, s.userdata, true);
          _wdv.setUint16(out + 8, s.err || 0, true);
          _wu8[out + 10] = s.tag;
          if (s.tag !== 0 && !s.err) { _wdv.setBigUint64(out + 16, 1n, true); _wdv.setUint16(out + 24, s.hup, true); }
        });
        _wdv.setUint32(neventsPtr, evs.length, true);
        return 0;
      }
      if (minWaitMs > 0 && minWaitMs < Infinity) {
        _sleepCell ||= new Int32Array(new SharedArrayBuffer(4));
        Atomics.wait(_sleepCell, 0, 0, minWaitMs);
      }
      wv();
      for (let i = 0; i < subs.length; i++) {
        const out = outPtr + i * 32;
        _wu8.fill(0, out, out + 32);
        _wdv.setBigUint64(out, subs[i].userdata, true);
        _wdv.setUint16(out + 8, 0, true);
        _wu8[out + 10] = subs[i].tag;
      }
      _wdv.setUint32(neventsPtr, subs.length, true);
      return 0;
    },
    sock_accept() { return 52; },
    sock_recv() { return 52; },
    sock_send() { return 52; },
    sock_shutdown() { return 52; },
  };

  let rc = 0;
  try {
    const imports = { wasi_snapshot_preview1: wasi }; // [k7-L2]
    // [k7-L2] programs that import "linshell" (liblsproc.a: spawn, exec, wait, pipe, fork): ls-wasi-fork.js
    if (self.LSWM) self.LSWM.attach(wasmModule, imports, { wasiFds, mem: () => mem }); // [k8-sys] mmap: ls-wasi-mman.js
    const lsf = self.LSWF ? self.LSWF.attach(wasmModule, imports, { wasiFds, allocWfd, opts, args, envBytes, mem: () => mem }) : null;
    lswNetAttach(imports, { wasiFds, allocWfd, mem: () => mem }); // [go-net]
    const inst = lswt ? lswt.instantiate(wasmModule, imports) // [k7-L1] imports its shared memory and wasi.thread-spawn
      : new WebAssembly.Instance(wasmModule, imports); // [k7-L2] was: { wasi_snapshot_preview1: wasi }
    mem = lswt ? lswt.memory : inst.exports.memory; // [k7-L1]
    LSW.memPages = () => mem ? mem.buffer.byteLength >>> 16 : 0; // [k8-mem]
    if (lswt && lswt.entry) { // [k7-L1] a thread: wasi_thread_start
      lswt.entry(inst);
    } else if (lsf) lsf.run(inst); // [k7-L2] _start, plus the unwind/rewind loop of a real fork
    else if (typeof inst.exports._start === 'function') { // [k7-L2] else
      inst.exports._start();
    } else if (typeof inst.exports._initialize === 'function') {
      inst.exports._initialize();
    }
  } catch (e) {
    if (e instanceof WasiExit) {
      rc = e.code;
    } else {
      throw e;
    }
  } finally {
    // Close any leaked kernel fds opened by this WASI instance (preserve 0,1,2)
    if (!lswt) for (const [wfd, ent] of wasiFds) { // [k7-L1] a threaded program's files are closed by the kernel at exit
      if (wfd >= 4 && ent.kfd >= 0) {
        try { lswSys(57, ent.kfd); } catch (_) {}
      }
    }
  }
  return rc;
}

// [go-net] Sockets for WASI programs, as a reserved pid of the import linshell.wait:
//   linshell.wait(0x4C534E54, args: i32, nr: i32) -> i32
// Not an import of its own, so that a program which only might use the network also starts on a runner without this
// code: there the pid does not exist and the answer is -ECHILD (-12).
// nr is a Linux (arm64) socket call number, args points to its arguments as an array of i32, pointers are addresses in
// the program. Results are >= 0 or -errno in WASI numbers (SO_ERROR too is a WASI number). Constants and sockaddr
// layouts are Linux's, struct sizes 32-bit. The kernel side is lsnet.js, reached through its ioctl; data is copied
// through this worker's IPC memory. Descriptors are ordinary WASI ones: fd_read, fd_write, fd_close, poll_oneoff and
// fd_fdstat_set_flags(NONBLOCK) work on them. Used by the patched Go (translate/build-go); any language can call it.
// Also here, because old runners ignore it harmlessly: linshell.spawn with flag 0x10000 in attr[0] stores a pidfd
// (readable when the child has exited, see pidfd_open(2)) of the new child in attr[7].
const LSW_ERR = { 1: 63, 2: 44, 4: 27, 5: 29, 9: 8, 11: 6, 12: 48, 13: 2, 14: 21, 17: 20, 22: 28, 24: 33, 25: 59, 32: 64, 38: 52, 88: 57,
  89: 17, 90: 35, 91: 67, 92: 50, 93: 66, 94: 58, 95: 58, 97: 5, 98: 3, 99: 4, 100: 38, 101: 40, 103: 13, 104: 15, 105: 42, 106: 30,
  107: 53, 110: 73, 111: 14, 112: 23, 113: 23, 114: 7, 115: 26 };
function lswNetAttach(imports, ctx) {
  const { wasiFds, allocWfd } = ctx;
  if (imports.linshell && imports.linshell.spawn) {
    const spawn = imports.linshell.spawn;
    imports.linshell.spawn = (pathP, argvP, envpP, opsP, attrP) => {
      const r = spawn(pathP, argvP, envpP, opsP, attrP);
      const d = new DataView(ctx.mem().buffer);
      if (r > 0 && (d.getInt32(attrP, true) & 0x10000)) {
        const k = lswSys(434 /* pidfd_open */, r, 0);
        if (k >= 0) { const w = allocWfd(); wasiFds.set(w, { kfd: k }); d.setInt32(attrP + 28, w, true); }
      }
      return r;
    };
  }
  if (!imports.linshell || !imports.linshell.wait) return;
  const wait = imports.linshell.wait;
  imports.linshell.wait = (pid, p, n) => pid === 0x4C534E54 ? sock(n, p) : wait(pid, p, n);
  const ADDR_CAP = 128, OPT_CAP = 256; // in the PATH1 / PATH2 scratch areas
  const sock = (nr, argsP) => {
    ipcViews();
    let m = new Uint8Array(ctx.mem().buffer), d = new DataView(m.buffer);
    const a = [0, 1, 2, 3, 4, 5].map((i) => d.getInt32(argsP + 4 * i, true));
    const call = (...v) => {
      ipcViews();
      for (let i = 0; i < v.length; i++) LSW.H32[(IOV_SCR >> 2) + i] = v[i];
      const r = lswSys(29 /* ioctl */, nr, 0x4C534E54, IOV_SCR);
      ipcViews(); m = new Uint8Array(ctx.mem().buffer); d = new DataView(m.buffer);
      return r < 0 ? -(LSW_ERR[-r] || 29 /* EIO */) : r;
    };
    const addFd = (k) => { const w = allocWfd(); wasiFds.set(w, { kfd: k, sock: true }); return w; };
    const inAddr = (p, n) => { if (!p) return [0, 0]; n = Math.min(n >>> 0, ADDR_CAP); LSW.HU8.set(m.subarray(p >>> 0, (p >>> 0) + n), PATH1_SCR); return [PATH1_SCR, n]; };
    const LEN_P = PATH1_SCR + ADDR_CAP;
    const wantAddr = (p, lenP) => { if (!p || !lenP) return [0, 0]; LSW.H32[LEN_P >> 2] = ADDR_CAP; return [PATH1_SCR, LEN_P]; };
    const outAddr = (p, lenP) => {
      if (!p || !lenP) return;
      const n = LSW.HU32[LEN_P >> 2], cap = d.getUint32(lenP >>> 0, true);
      m.set(LSW.HU8.subarray(PATH1_SCR, PATH1_SCR + Math.min(n, cap, ADDR_CAP)), p >>> 0);
      d.setUint32(lenP >>> 0, n, true);
    };
    if (nr === 198) { const r = call(a[0], a[1], a[2]); return r < 0 ? r : addFd(r); } // socket
    if (nr === 199) { // socketpair
      const r = call(a[0], a[1], a[2], PATH2_SCR);
      if (r < 0) return r;
      const k0 = LSW.H32[PATH2_SCR >> 2], k1 = LSW.H32[(PATH2_SCR >> 2) + 1];
      d.setInt32(a[3] >>> 0, addFd(k0), true); d.setInt32((a[3] >>> 0) + 4, addFd(k1), true);
      return 0;
    }
    const ent = wasiFds.get(a[0]);
    if (!ent || ent.kfd < 0) return -8; // EBADF
    const k = ent.kfd;
    switch (nr) {
      case 200: case 203: { const [p, n] = inAddr(a[1], a[2]); return call(k, p, n); } // bind, connect
      case 201: case 210: return call(k, a[1]); // listen, shutdown
      case 202: case 242: { // accept, accept4
        const [p, l] = wantAddr(a[1], a[2]), r = call(k, p, l, nr === 242 ? a[3] : 0);
        if (r < 0) return r;
        outAddr(a[1], a[2]);
        return addFd(r);
      }
      case 204: case 205: { const [p, l] = wantAddr(a[1], a[2]), r = call(k, p, l); if (r >= 0) outAddr(a[1], a[2]); return r; } // getsockname, getpeername
      case 206: { // sendto; a stream may send less than asked
        const n = Math.min(a[2] >>> 0, LSW.DATA_CAP);
        if (n) LSW.HU8.set(m.subarray(a[1] >>> 0, (a[1] >>> 0) + n), DATA_BASE);
        const [p, l] = inAddr(a[4], a[5]);
        return call(k, DATA_BASE, n, a[3], p, l);
      }
      case 207: { // recvfrom
        const n = Math.min(a[2] >>> 0, LSW.DATA_CAP), [p, l] = wantAddr(a[4], a[5]);
        const r = call(k, DATA_BASE, n, a[3], p, l);
        if (r < 0) return r;
        m.set(LSW.HU8.subarray(DATA_BASE, DATA_BASE + Math.min(r, n)), a[1] >>> 0);
        outAddr(a[4], a[5]);
        return r;
      }
      case 208: { // setsockopt
        const n = Math.min(a[4] >>> 0, OPT_CAP);
        LSW.HU8.set(m.subarray(a[3] >>> 0, (a[3] >>> 0) + n), PATH2_SCR);
        return call(k, a[1], a[2], PATH2_SCR, n);
      }
      case 209: { // getsockopt
        const cap = Math.min(d.getUint32(a[4] >>> 0, true), OPT_CAP), L = PATH2_SCR + OPT_CAP;
        LSW.HU32[L >> 2] = cap;
        const r = call(k, a[1], a[2], PATH2_SCR, L);
        if (r < 0) return r;
        if (a[1] === 1 && a[2] === 4) LSW.H32[PATH2_SCR >> 2] = LSW_ERR[LSW.H32[PATH2_SCR >> 2]] || (LSW.H32[PATH2_SCR >> 2] ? 29 : 0); // SO_ERROR
        const n = Math.min(LSW.HU32[L >> 2], cap);
        m.set(LSW.HU8.subarray(PATH2_SCR, PATH2_SCR + n), a[3] >>> 0);
        d.setUint32(a[4] >>> 0, n, true);
        return 0;
      }
    }
    return -52; // ENOSYS
  };
}

// [r3-L4] Generic WASI preview1 user-program worker entrypoint (ls-wasi.js).
// Instantiates any user-compiled .wasm executable directly from LinShell's filesystem.

self.onmessage = (e) => {
  const d = e.data;
  if (d.cmd === 'initWasm') {
    LSW.workerId = d.workerId;
    LSW.prog = d.wasmProgram;
    LSW.ipcMem = d.wasmMemory;
    LSW.mod = d.wasmModule;
    LSW.maxPages = d.lswMaxPages || 0; // [k8-mem]
    postMessage({ cmd: 'initWasmDone', workerId: d.workerId });
  } else if (d.cmd === 'startProcess') {
    Object.assign(LSW, {
      pid: d.ecvPid,
      execveBuf: d.execveBuf,
      childMonitor: d.childMonitor,
      parMonitor: d.parMonitor,
      copyFinBell: d.copyFinBell,
      PTY_AtomicBuffer: d.PTY_AtomicBuffer,
      FIFO_AtomicBuf: d.FIFO_AtomicBuf,
    });
    try {
      const fk = d.lsnFork && d.lsnFork.lsw; // [k7-L2] a forked child (ls-wasi-fork.js): arguments and environment of its parent
      const { args, envBytes } = fk || lswFetchArgsEnv(d.processType); // [k7-L2] fk ||
      const cwd = fk ? '' : lswGetCwd(); // [k7-L2] fk ? '' :
      // Pass real kernel cwd to lsn-cwd.o constructor (which chdirs and unsets __LSN_CWD)
      const fullEnv = fk ? envBytes : envBytes.concat([_enc.encode('__LSN_CWD=' + cwd)]); // [k7-L2] fk ? envBytes :
      const rc = lswRunWasi(LSW.mod, args.length ? args : [LSW.prog || 'a.out'], fullEnv, Object.assign({}, self.LSWT ? self.LSWT.mainOpts(LSW.mod) : undefined, fk ? { lswFork: d.lsnFork } : {})); // [k7-L1] [k7-L2] 4th argument
      lswExit(rc);
    } catch (err) {
      LSW_TRAP(err);
    }
  } else if (d.cmd === 'startThread' && self.LSWT) { // [k7-L1]
    self.LSWT.startThread(d);
  }
};

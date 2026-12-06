// Phase 4: the effect-block layout and the block-template policy. No DOM code; no pedal access.
// Evidence: docs/H_BLOCK_LAYOUT_CHECK.md (H-BL and C0-C2, firmware 1.8.0, 2026-12-05) and
// docs/PHASE4_BLOCK_TEMPLATES.md.
//
// Block n starts at file offset 0xA0 + 72 × n and is laid out as
//   +0..+3 14 00 44 00 (type, size 68) · +4 the block index · +5 on/off · +6..+7 0F 00
//   +8..+11 model code (u32 LE; the high byte is the model family) · +12..+71 15 × float32 LE values.
// DIRECTLY VERIFIED on our pedal (one changed byte each): +5 of AMP, CAB and MOD; the low model byte
// (+8) of all three; AMP values 0, 3, 4, 5, CAB value 1, MOD value 0; the chain order (0x94-0x9E),
// which is outside the blocks. INFERRED (donpark, GP200 Studio, the same 4-byte stride): the whole u32
// model code, every other value position, and +8..+71 (64 bytes) as one unit. A block template copies
// exactly that unit, verbatim: the copy range is inferred, which is why every apply is verified by a
// whole-patch read-back. Whether the pedal accepts a block from another patch is W1-W3's question.
//
// The policy is one table: a block may be saved or applied only if its row allows its model. Adding a
// block later is a new row, after its own hardware check.
//
// SPDX-License-Identifier: GPL-3.0-only

import { CONTENT_FILE_START } from "./patch.js";
import { EXPECTED_DUMP_LEN } from "./sysex.js";

export const BLOCK_FILE_START = 0xa0;
export const BLOCK_SIZE = 72;
export const BLOCK_COUNT = 11;
/** The copied range inside a block: model code and the 15 values (+8..+71). */
export const BLOCK_COPY_FROM = 8;
export const BLOCK_COPY_BYTES = 64;

/** File offset where block n starts. */
export const blockFileStart = (n) => BLOCK_FILE_START + BLOCK_SIZE * n;
const dumpAt = (n, rel) => blockFileStart(n) + rel - CONTENT_FILE_START;

const isAmp = (m) => m >>> 24 === 0x07; // conventional amps; 0x08 "extra" and 0x0F SnapTone excluded
const isCab = (m) => m >>> 16 === 0x0a00; // conventional cabinets; 0x0A10xxxx is a User IR
const isMod = (m) => m >>> 24 === 0x04 || m === 0x01000029 || m === 0x0100002e; // + Detune, Bit Smash (decision 3)

/** The block-template policy (PHASE4_BLOCK_TEMPLATES.md section 4). Every row is hardware-verified. */
export const BLOCK_POLICY = Object.freeze([
  { role: "AMP", block: 3, allows: isAmp, what: "a conventional amp" },
  { role: "CAB", block: 5, allows: isCab, what: "a conventional cabinet (not a User IR)" },
  { role: "MOD", block: 7, allows: isMod, what: "a conventional modulation effect" },
].map(Object.freeze));
/** Plain words for each role, for the interface ("the template's amp and cabinet"). */
export const ROLE_WORD = Object.freeze({ AMP: "amp", CAB: "cabinet", MOD: "MOD effect" });
export const roleWord = (role) => ROLE_WORD[role] ?? role;
export const ROLE_BLOCK = Object.freeze(Object.fromEntries(BLOCK_POLICY.map((p) => [p.role, p.block])));
export const policyFor = (block) => BLOCK_POLICY.find((p) => p.block === block) ?? null;
export const roleOf = (block) => policyFor(block)?.role ?? `block ${block}`;

/** "0x0700006B": the only model naming for now (decision 2, option C: no model names). */
export const modelText = (m) => `0x${(m >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;

function needDump(dump) {
  if (!(dump instanceof Uint8Array) || dump.length !== EXPECTED_DUMP_LEN) {
    throw new Error(`a complete ${EXPECTED_DUMP_LEN}-byte patch is needed, got ${dump?.length ?? "none"}`);
  }
}

/** The model code (u32 LE) of block n in a dump. */
export function blockModel(dump, n) {
  const at = dumpAt(n, BLOCK_COPY_FROM);
  return (dump[at] | (dump[at + 1] << 8) | (dump[at + 2] << 16) | (dump[at + 3] << 24)) >>> 0;
}

/** Is block n switched on (+5)? */
export const blockOn = (dump, n) => dump[dumpAt(n, 5)] !== 0;

/** Does block n carry the header every block on file has (14 00 44 00 n · 0F 00)? */
export function blockHeaderOk(dump, n) {
  const h = (rel) => dump[dumpAt(n, rel)];
  return h(0) === 0x14 && h(1) === 0 && h(2) === 0x44 && h(3) === 0 && h(4) === n && h(6) === 0x0f && h(7) === 0;
}

/** A copy of block n's model and values (+8..+71, 64 bytes). */
export function blockBytes(dump, n) {
  needDump(dump);
  const at = dumpAt(n, BLOCK_COPY_FROM);
  return dump.slice(at, at + BLOCK_COPY_BYTES);
}

/** Model code (u32 LE) at the start of a 64-byte block copy. */
export const bytesModel = (bytes) => ((bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0);

/**
 * Why `{block, bytes}` may not be saved or applied, or null when it may. Checks the policy table and
 * the size; nothing else about the bytes is interpreted.
 */
export function blockRefusal({ block, bytes }) {
  const p = policyFor(block);
  if (!p) return `block ${block} is not one a template may hold (only ${BLOCK_POLICY.map((x) => `${x.role} (block ${x.block})`).join(", ")})`;
  if (!(bytes instanceof Uint8Array) || bytes.length !== BLOCK_COPY_BYTES) return `the ${p.role} block is ${bytes?.length ?? "no"} bytes, expected ${BLOCK_COPY_BYTES}`;
  const m = bytesModel(bytes);
  if (!p.allows(m)) return `the ${p.role} model ${modelText(m)} is not ${p.what}`;
  return null;
}

/** The dump with each `{block, bytes}` written over that block's +8..+71. Everything else is kept byte for byte. */
export function withBlocks(dump, blocks) {
  needDump(dump);
  const out = Uint8Array.from(dump);
  for (const b of blocks) {
    const why = blockRefusal(b);
    if (why) throw new Error(why);
    out.set(b.bytes, dumpAt(b.block, BLOCK_COPY_FROM));
  }
  return out;
}

/**
 * The 12 control-assignment records (capture.js has their index bytes): 9 EXP records of 16 bytes
 * from 0x3B8 and 3 records of 8 bytes from 0x448. Each record's +5 byte names the block it controls
 * (0xFF or 0x0B: none). CTRL on/off assignments are not records: they are a block bitmask in the tail
 * (D7, hardware: CTRL 1 → MOD set file 0x468 00 → 80, bit 7 = block 7, and no record changed), switch whole
 * blocks, and are outside every copied range, so they are not listed and never refuse an apply.
 */
export const ASSIGNMENT_RECORDS = Object.freeze([
  ...Array.from({ length: 9 }, (_, i) => ({ name: `expression assignment ${i + 1}`, blockFileOffset: 0x3b8 + 16 * i + 5 })),
  ...Array.from({ length: 3 }, (_, i) => ({ name: `control assignment ${i + 1} (0x${(0x448 + 8 * i).toString(16)})`, blockFileOffset: 0x448 + 8 * i + 5 })),
].map(Object.freeze));

/** The assignment records of a dump that name block n. */
export function assignmentsNaming(dump, n) {
  return ASSIGNMENT_RECORDS.filter((r) => dump[r.blockFileOffset - CONTENT_FILE_START] === n);
}

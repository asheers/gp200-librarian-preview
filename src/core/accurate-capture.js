// 0.15.0: the accurate (same-model grouped) capture behind every backup.
// Evidence: H-GC3 (hardware, firmware 1.8.2, 2026-12-07; C:\GP 200\CaptureCompare\H_GC3_CHECK.md), after H-GC2 found that
// an active patch can REMAP a non-zero assignment index (docs/ACTIVE_SLOT_CAPTURE.md), not only clamp it to 0.
//
// The rule: the parameter index of an assignment record that names an effect block (0..10) is trusted only from a read
// made while a patch with the SAME model in that block is active, whatever its value. Every other byte of a read does not
// depend on the active patch. So: one ordinary read of every slot, then a greedy cover of the (block, model) pairs of the
// slots being backed up by patches with that model; each cover is selected (its echo proves it), read, and its models
// checked from that read while active; its targets are read, their models checked, and each index is taken from such a
// read only. The ordinary read is never trusted for these bytes.
//
// Fails closed (CaptureError, no result) on: a record without a verified same-model source; two trusted reads of one record
// that disagree; any other byte that differs from the ordinary read (the pedal changed during the backup); no echo, a bad
// read, a footswitch, lost ownership or a guard refusal. Sends only reads and preset changes, under the guard's capture
// permit, which refuses every upload. Comparison rules and the read-volatile list are not changed.
//
// SPDX-License-Identifier: GPL-3.0-only

import { ASSIGNMENT_INDEX_FILE_OFFSETS as IDX, CaptureError, echoed, isActive } from "./capture.js";
import { BLOCK_COUNT, blockModel } from "./layout.js";
import { ALL_SLOTS, slotToDisplayLabel as label } from "./slots.js";
import { EXPECTED_DUMP_LEN } from "./sysex.js";
import { classifyDumpDiff } from "./volatile.js";

export const CAPTURE_METHOD = "same-model/1";

const MAX_BLOCK = BLOCK_COUNT - 1;
const at = (fileOff) => fileOff - 0x28;
const pairKey = (block, model) => `${block}:${model >>> 0}`;
const hex = (n) => `0x${n.toString(16).toUpperCase()}`;

/** Every model-dependent record of one dump: [{off, block, model, key}]. */
export function modelRecords(dump) {
  const out = [];
  for (const off of IDX) {
    const block = dump[at(off) - 1];
    if (block <= MAX_BLOCK) {
      const model = blockModel(dump, block);
      out.push({ off, block, model, key: pairKey(block, model) });
    }
  }
  return out;
}

/** Is file offset `off` of `target` trusted in a read made with `active` active? */
export function trustedUnder(target, active, off) {
  if (!IDX.includes(off)) return true;
  const block = target[at(off) - 1];
  return block > MAX_BLOCK || blockModel(active, block) === blockModel(target, block);
}

/**
 * The plan: every model-dependent record of `targets`, covered greedily (ties: lowest slot) by any read slot with the
 * same model in that block. A target always covers its own pairs, so every pair is coverable.
 * @param {(Uint8Array|null)[]} dumps an ordinary read, by slot
 * @param {number[]} targets
 */
export function planAccurate(dumps, targets) {
  const records = [];
  for (const slot of targets) for (const r of modelRecords(dumps[slot])) records.push({ slot, ...r });
  const need = new Map(records.map((r) => [r.key, { key: r.key, block: r.block, model: r.model }]));
  const slots = ALL_SLOTS.filter((s) => dumps[s]);
  const offers = new Map(slots.map((s) => [s, new Set(Array.from({ length: BLOCK_COUNT }, (_, b) => pairKey(b, blockModel(dumps[s], b))))]));
  const left = new Set(need.keys());
  const chosen = [];
  while (left.size) {
    let best = -1, bestN = 0;
    for (const s of slots) {
      let n = 0;
      for (const k of offers.get(s)) if (left.has(k)) n++;
      if (n > bestN) { best = s; bestN = n; }
    }
    if (best < 0) throw new Error("internal: a (block, model) pair has no covering patch");
    const got = [...offers.get(best)].filter((k) => left.has(k));
    for (const k of got) left.delete(k);
    chosen.push({ slot: best, pairs: got.map((k) => need.get(k)) });
  }
  chosen.sort((a, b) => a.slot - b.slot);
  for (const sel of chosen) {
    const keys = new Set(sel.pairs.map((p) => p.key));
    sel.targets = [...new Set(records.filter((r) => keys.has(r.key)).map((r) => r.slot))].sort((a, b) => a - b);
  }
  return { records, pairs: need.size, selections: chosen };
}

/**
 * Run the accurate capture. `dumps` must be a fresh, complete-enough ordinary read (every target and every slot that
 * may cover one). Returns the targets' true bytes and the provenance for the backup's manifest; throws CaptureError.
 * The pedal ends on the patch that was active before, if the app knew it (proven by an echo); otherwise on the last
 * patch selected.
 * @param {{targets: number[], ownership: object, log?: object, echoWaitMs?: number, onProgress?: (done: number, total: number) => void,
 *   operationHeld?: boolean, what?: string}} opts operationHeld: the caller already holds the operation lock (the
 *   executor, stage 2), so it is not taken again; `what` names the run in the log
 * @returns {Promise<{dumps: Map<number, Uint8Array>, provenance: object, sources: Map<string, {value: number, cover: number, read: number}>}>}
 */
export async function accurateCapture(device, dumps, {
  targets, ownership, log = null, echoWaitMs = 1000, onProgress = () => {}, operationHeld = false, what = "Accurate backup",
}) {
  if (!targets?.length) throw new CaptureError("failed", "nothing to back up");
  for (const t of targets) if (dumps[t]?.length !== EXPECTED_DUMP_LEN) throw new CaptureError("bad-read", `${label(t)} was not read.`);
  const plan = planAccurate(dumps, targets);
  const started = performance.now();
  const original = device.activeSlot?.how === "echo" ? device.activeSlot.slot : null;
  const byTarget = new Map();
  for (const r of plan.records) byTarget.set(r.slot, [...(byTarget.get(r.slot) ?? []), r]);
  const sources = new Map(); // `${slot}|${off}` -> {value, cover, read}
  const seen = new Map(); // `${slot}|${off}` -> every trusted value read
  let selections = 0, reads = 0, endedOn = null;
  let operation = null, permit = null, unsubscribe = () => {};

  try {
    try {
      if (typeof ownership?.beginOperation !== "function") throw new Error("no pedal ownership was given");
      if (!operationHeld) operation = await ownership.beginOperation();
    } catch (e) {
      throw new CaptureError("not-owner", `${e.message}.`);
    }
    unsubscribe = ownership.whenLost(() => device.output.revokePermit());
    await device.enterEditorMode();
    const external = device.externalPresetChanges;
    permit = device.beginCapture([...ALL_SLOTS]); // preset changes only; the guard refuses any upload under it
    const select = async (slot) => {
      await device.selectSlot(slot);
      selections++;
      if (!(await echoed(device, slot, echoWaitMs))) throw new CaptureError("no-echo", `The pedal did not confirm the change to ${label(slot)}.`);
      endedOn = slot;
    };
    const read = async (slot, active) => {
      const { decoded } = await device.readDump(slot);
      reads++;
      if (decoded?.length !== EXPECTED_DUMP_LEN) throw new CaptureError("bad-read", `${label(slot)} read ${decoded?.length ?? "no"} bytes.`);
      if (device.externalPresetChanges !== external || !isActive(device, active)) {
        throw new CaptureError("pedal-activity", `The pedal changed patch while ${label(slot)} was being read (a footswitch?).`);
      }
      // Only a model-dependent index may differ from the ordinary read; anything else means the patch changed.
      const other = classifyDumpDiff(dumps[slot], decoded).content.filter((d) => !(IDX.includes(d.off) && dumps[slot][at(d.off) - 1] <= MAX_BLOCK));
      if (other.length) {
        throw new CaptureError("changed", `${label(slot)} changed while it was being read (${other.slice(0, 3).map((d) => hex(d.off)).join(", ")}).`);
      }
      return { dump: decoded, seq: reads };
    };

    log?.info(`${what}: ${targets.length} slot(s), ${plan.records.length} model-dependent record(s), ${plan.pairs} (block, model) pair(s), ` +
      `${plan.selections.length} covering patch(es)`, { keep: true });
    if (plan.selections.length) {
      // Leave the active patch first, as capture.js does: its unsaved edits are not stored bytes.
      const park = plan.selections[0].slot ^ 1;
      await device.selectSlot(park);
      selections++;
      await echoed(device, park, echoWaitMs); // no proof needed, and none comes if the pedal was already there
    }
    let done = 0;
    for (const sel of plan.selections) {
      await select(sel.slot);
      const own = await read(sel.slot, sel.slot);
      const verified = new Set();
      for (const p of sel.pairs) {
        if (blockModel(own.dump, p.block) !== p.model) {
          throw new CaptureError("changed", `${label(sel.slot)} block ${p.block} holds another model while active than in the ordinary read.`);
        }
        verified.add(p.key);
      }
      for (const t of sel.targets) {
        const r = t === sel.slot ? own : await read(t, sel.slot);
        for (const rec of byTarget.get(t) ?? []) {
          if (!trustedUnder(dumps[t], own.dump, rec.off)) continue;
          if (blockModel(r.dump, rec.block) !== rec.model) {
            throw new CaptureError("changed", `${label(t)} block ${rec.block} holds another model than in the ordinary read.`);
          }
          const k = `${t}|${rec.off}`;
          seen.set(k, [...(seen.get(k) ?? []), r.dump[at(rec.off)]]);
          if (verified.has(rec.key) && !sources.has(k)) sources.set(k, { value: r.dump[at(rec.off)], cover: sel.slot, read: r.seq });
        }
      }
      onProgress(++done, plan.selections.length);
    }
    for (const [k, values] of seen) {
      if (new Set(values).size > 1) {
        const [slot, off] = k.split("|").map(Number);
        throw new CaptureError("inconsistent", `${label(slot)} ${hex(off)} read ${values.join(", ")} with matching models active.`);
      }
    }
    const missing = plan.records.filter((r) => !sources.has(`${r.slot}|${r.off}`));
    if (missing.length) {
      throw new CaptureError("incomplete", `${missing.length} control assignment(s) could not be read with a matching model active ` +
        `(${missing.slice(0, 3).map((r) => `${label(r.slot)} ${hex(r.off)}`).join(", ")}).`);
    }
    if (original !== null && endedOn !== original) await select(original);
  } catch (e) {
    const err = e instanceof CaptureError ? e : new CaptureError("failed", `The accurate backup could not be made (${e.message}).`);
    log?.error(`${what} stopped: ${err.message}`);
    throw err;
  } finally {
    permit?.end();
    unsubscribe();
    operation?.end();
  }

  const out = new Map(targets.map((t) => [t, Uint8Array.from(dumps[t])]));
  let corrected = 0;
  for (const [k, src] of sources) {
    const [slot, off] = k.split("|").map(Number);
    const d = out.get(slot);
    if (d[at(off)] !== src.value) {
      corrected++;
      log?.info(`${what}: ${label(slot)} file ${hex(off)} read ${d[at(off)]} in the ordinary read, ${src.value} with ${label(src.cover)} active`, { keep: true });
    }
    d[at(off)] = src.value;
  }
  const ms = Math.round(performance.now() - started);
  const provenance = {
    method: CAPTURE_METHOD,
    activeAtStart: original === null ? null : label(original),
    endedOn: endedOn === null ? null : label(endedOn),
    records: plan.records.length, pairs: plan.pairs, selections, reads, corrected, ms,
  };
  log?.info(`${what} complete: ${selections} preset change(s), ${reads} read(s), ${corrected} value(s) corrected, ${(ms / 1000).toFixed(1)} s`, { keep: true });
  return { dumps: out, provenance, sources };
}

/**
 * Stage 2 (D2/D8, T1): true bytes of `slots` for a comparison check (the executor's input re-check and end-state check,
 * Check and recover, the Undo check). A fresh ordinary read of each slot, then the same-model capture with only these
 * slots as covering patches: each slot can cover its own records, so coverage is always complete, and slots that share
 * a model share one preset change. Fails closed (CaptureError) like the backup capture. Sends reads and preset changes
 * only, under the guard's capture permit.
 * @returns {Promise<Map<number, Uint8Array>>}
 */
export async function trustedReads(device, slots, { ownership, log = null, echoWaitMs = 1000, operationHeld = false, what = "Trusted check" }) {
  const dumps = new Array(ALL_SLOTS.length).fill(null);
  for (const s of slots) {
    let decoded;
    try {
      ({ decoded } = await device.readDump(s));
    } catch (e) {
      throw new CaptureError("bad-read", `${label(s)} could not be read (${e.message}).`);
    }
    if (decoded?.length !== EXPECTED_DUMP_LEN) throw new CaptureError("bad-read", `${label(s)} read ${decoded?.length ?? "no"} bytes.`);
    dumps[s] = decoded;
  }
  return (await accurateCapture(device, dumps, { targets: [...slots], ownership, log, echoWaitMs, operationHeld, what })).dumps;
}

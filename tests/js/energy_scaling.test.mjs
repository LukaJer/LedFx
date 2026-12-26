import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const scaling = require('../../ledfx_control/energy-scaling.js');

const {
  resolveScalingRule,
  buildSpeedPatch,
  buildDecayPatch,
  buildSensPatch,
  buildElementsPatch,
  buildBeatSkipPatch,
  buildAmbiencePatch,
} = scaling;

const prop = (min, max, def, type = 'number') => ({ minimum: min, maximum: max, default: def, type });

describe('Plan A2 Wave 1 — Declarative Effect Scaling', () => {
  it('fixes inverted decay polarity on classic rate-based effects (Peak = snappier)', () => {
    // strobe: higher strobe_decay / beat_decay = faster fade -> Peak increases them
    const strobeSchema = {
      strobe_decay: prop(1, 10, 1.5),
      beat_decay: prop(0, 10, 2.0),
    };
    const strobeChill = buildDecayPatch('strobe', 0.0, { strobe_decay: 2.0, beat_decay: 2.0 }, strobeSchema);
    const strobePeak = buildDecayPatch('strobe', 1.0, { strobe_decay: 2.0, beat_decay: 2.0 }, strobeSchema);
    assert.ok(strobePeak.strobe_decay > 2.0 && strobeChill.strobe_decay < 2.0);
    assert.ok(strobePeak.beat_decay > 2.0 && strobeChill.beat_decay < 2.0);

    // tube_kick_strobe: SAME key name strobe_decay, OPPOSITE polarity (persistence: higher = longer)
    const tubeKickSchema = {
      speed: prop(0.05, 10, 1.5),
      strobe_decay: prop(0.1, 0.95, 0.72),
      bass_decay: prop(0.1, 0.95, 0.75),
      kick_cooldown: prop(0.05, 0.5, 0.14),
    };
    const tkChill = buildDecayPatch('tube_kick_strobe', 0.0, { strobe_decay: 0.72, bass_decay: 0.75 }, tubeKickSchema);
    const tkPeak = buildDecayPatch('tube_kick_strobe', 1.0, { strobe_decay: 0.72, bass_decay: 0.75 }, tubeKickSchema);
    assert.ok(tkPeak.strobe_decay < 0.72 && tkChill.strobe_decay > 0.72);
    assert.ok(tkPeak.bass_decay < 0.75 && tkChill.bass_decay > 0.75);

    // real_strobe & power: *_decay_rate higher = faster fade -> Peak increases them
    const realStrobeSchema = { strobe_decay_rate: prop(0, 1, 0.5), bass_strobe_decay_rate: prop(0, 1, 0.5) };
    assert.ok(buildDecayPatch('real_strobe', 1.0, { strobe_decay_rate: 0.5, bass_strobe_decay_rate: 0.5 }, realStrobeSchema).strobe_decay_rate > 0.5);
    assert.ok(buildDecayPatch('real_strobe', 1.0, { strobe_decay_rate: 0.5, bass_strobe_decay_rate: 0.5 }, realStrobeSchema).bass_strobe_decay_rate > 0.5);

    const powerSchema = { bass_decay_rate: prop(0, 1, 0.4), sparks_decay_rate: prop(0, 1, 0.4) };
    const powPeak = buildDecayPatch('power', 1.0, { bass_decay_rate: 0.4, sparks_decay_rate: 0.4 }, powerSchema);
    assert.ok(powPeak.bass_decay_rate > 0.4 && powPeak.sparks_decay_rate > 0.4);

    // tube_amp_glow & tube_reese_swell: cooldown_speed / release_speed are decays (inv:false), NOT speeds!
    const ampSchema = { warmup_speed: prop(0.5, 10, 3.0), cooldown_speed: prop(0.5, 10, 2.0) };
    assert.equal('cooldown_speed' in buildSpeedPatch('tube_amp_glow', 1.0, { warmup_speed: 3, cooldown_speed: 2 }, ampSchema), false);
    assert.ok(buildDecayPatch('tube_amp_glow', 1.0, { warmup_speed: 3, cooldown_speed: 2 }, ampSchema).cooldown_speed > 2.0);

    const reeseSchema = { twist_speed: prop(0.05, 5, 0.8), release_speed: prop(0.5, 10, 2.0) };
    assert.equal('release_speed' in buildSpeedPatch('tube_reese_swell', 1.0, { twist_speed: 0.8, release_speed: 2 }, reeseSchema), false);
    assert.ok(buildDecayPatch('tube_reese_swell', 1.0, { twist_speed: 0.8, release_speed: 2 }, reeseSchema).release_speed > 2.0);
  });

  it('prevents buildSpeedPatch from hijacking decay keys when no speed key exists', () => {
    const strobeSchema = { strobe_decay: prop(1, 10, 2), beat_decay: prop(0, 10, 2) };
    assert.deepEqual(buildSpeedPatch('strobe', 1.0, { strobe_decay: 2, beat_decay: 2 }, strobeSchema), {});
  });

  it('resolves high_sensitivity collision between rain and tube_monolith_shadow', () => {
    const rainSchema = { lows_sensitivity: prop(0.03, 0.99, 0.2), high_sensitivity: prop(0.03, 0.99, 0.2) };
    const rainPeak = buildSensPatch('rain', 1.0, { lows_sensitivity: 0.2, high_sensitivity: 0.2 }, rainSchema);
    assert.ok(rainPeak.high_sensitivity < 0.2, 'rain high_sensitivity is inverse (lower = more drops)');

    const monoSchema = { bass_sensitivity: prop(0.1, 3.0, 1.0), high_sensitivity: prop(0.1, 3.0, 1.0), spark_2_sensitivity: prop(0.1, 3.0, 1.0) };
    const monoPeak = buildSensPatch('tube_monolith_shadow', 1.0, { bass_sensitivity: 1.0, high_sensitivity: 1.0, spark_2_sensitivity: 1.0 }, monoSchema);
    assert.ok(monoPeak.high_sensitivity > 1.0, 'tube_monolith_shadow high_sensitivity is direct (higher = more sparks)');
    assert.ok(monoPeak.bass_sensitivity > 1.0);
    assert.ok(monoPeak.spark_2_sensitivity > 1.0);
  });

  it('eliminates multiplicative double-scaling blowups and caps sensitive multipliers', () => {
    // tube_tiktok: idle_speed disabled because speed already multiplies it
    const ttSchema = { speed: prop(0.05, 10, 1.0), idle_speed: prop(0, 5, 0.5) };
    const ttPeak = buildSpeedPatch('tube_tiktok', 1.0, { speed: 1.0, idle_speed: 0.5 }, ttSchema);
    assert.ok(ttPeak.speed > 1.0);
    assert.equal('idle_speed' in ttPeak, false);

    // plasmawled: speed_multiplication disabled
    const pwSchema = { speed: prop(0.1, 10, 1.0), speed_multiplication: prop(0.1, 5, 1.0) };
    assert.equal('speed_multiplication' in buildSensPatch('plasmawled', 1.0, { speed: 1.0, speed_multiplication: 1.0 }, pwSchema), false);

    // scan_multi: decay (audio ExpFilter) ignored, trail_decay scaled, multiplier capped at 1.4x
    const smSchema = { speed: prop(0, 10, 1.0), min_speed: prop(0, 10, 0.0), decay: prop(0.01, 0.99, 0.3), trail_decay: prop(0, 0.98, 0.7), multiplier: prop(0.1, 10, 2.0) };
    const smDecay = buildDecayPatch('scan_multi', 1.0, { decay: 0.3, trail_decay: 0.7 }, smSchema);
    assert.equal('decay' in smDecay, false);
    assert.ok(smDecay.trail_decay < 0.7);
    const smSens = buildSensPatch('scan_multi', 1.0, { multiplier: 2.0 }, smSchema);
    assert.equal(smSens.multiplier, 2.8); // 2.0 * 1.4 cap (not 2.0 * 2.8 = 5.6!)
    const smSpd = buildSpeedPatch('scan_multi', 1.0, { speed: 1.0, min_speed: 0.0 }, smSchema);
    assert.equal(smSpd.min_speed, 0); // skipIfZero keeps static min_speed=0 at 0
  });

  it('never patches dead keys and enforces minClamp on cooldown gaps', () => {
    const deadSpeedSchema = { speed: prop(0.05, 10, 1.5), reactivity: prop(0.1, 3.0, 1.0), decay: prop(0.1, 0.98, 0.8) };
    for (const eff of ['tube_piston', 'tube_ring_beat', 'tube_solid_beat', 'tube_split_vu', 'tube_kick_strobe', 'pixels']) {
      assert.equal('speed' in buildSpeedPatch(eff, 1.0, { speed: 1.5 }, deadSpeedSchema), false, `${eff}.speed should not be patched`);
    }
    for (const eff of ['tube_ring_beat', 'tube_solid_beat', 'tube_gate']) {
      assert.equal('reactivity' in buildSensPatch(eff, 1.0, { reactivity: 1.0 }, deadSpeedSchema), false, `${eff}.reactivity should not be patched`);
    }

    // min_beat_gap obeys minClamp=0.06 so Peak never crushes normal 0.12 gap into 0.043 strobe mush
    const bfSchema = { min_beat_gap: prop(0.02, 1.0, 0.12) };
    const bfPeak = buildSpeedPatch('tube_beat_flash', 1.0, { min_beat_gap: 0.12 }, bfSchema);
    assert.equal(bfPeak.min_beat_gap, 0.06);
    // If scene intentionally saved 0.04 (< 0.06), never clamp ABOVE base!
    const bfCustomPeak = buildSpeedPatch('tube_beat_flash', 1.0, { min_beat_gap: 0.04 }, bfSchema);
    assert.ok(bfCustomPeak.min_beat_gap <= 0.04);
  });

  it('keeps neutral val=0.5 identical to baseCfg across all roles', () => {
    const schema = { speed: prop(0.05, 10, 1.0), decay: prop(0.1, 0.98, 0.78), sensitivity: prop(0.1, 3.0, 1.2) };
    assert.deepEqual(buildSpeedPatch('tube_wave', 0.5, { speed: 0.42 }, schema), { speed: 0.42 });
    assert.deepEqual(buildDecayPatch('tube_wave', 0.5, { decay: 0.81 }, schema), { decay: 0.81 });
    assert.deepEqual(buildSensPatch('tube_wave', 0.5, { sensitivity: 1.35 }, schema), { sensitivity: 1.35 });
    assert.equal(resolveScalingRule('strobe', 'strobe_decay')?.inv, false);
    assert.equal(resolveScalingRule('tube_kick_strobe', 'strobe_decay')?.inv, true);
  });

  it('keeps elements, beat_skip, and ambience helpers working with schemaOverride', () => {
    const bfSchema = {
      flash_count: prop(1, 6, 2, 'integer'),
      beat_skip: prop(1, 4, 1, 'integer'),
      base_brightness: prop(0, 1, 0.2),
      flash_brightness: prop(0, 1, 1.0),
    };
    assert.ok(buildElementsPatch('tube_beat_flash', 1.0, { flash_count: 2 }, bfSchema).flash_count >= 4);
    assert.equal(buildBeatSkipPatch('tube_beat_flash', 0.1, { beat_skip: 1 }, false, bfSchema).beat_skip, 3);
    assert.equal(buildBeatSkipPatch('tube_beat_flash', 0.1, { beat_skip: 1 }, true, bfSchema).beat_skip, 1);
    const ambChill = buildAmbiencePatch('tube_beat_flash', 0.1, { base_brightness: 0.2, flash_brightness: 1.0 }, {}, false, bfSchema);
    assert.ok(ambChill.base_brightness > 0.2 && ambChill.flash_brightness < 1.0);
  });
});

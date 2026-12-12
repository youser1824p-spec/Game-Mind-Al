'use strict';

const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

for (const id of ['genshinCombatControlPanel', 'genshinCombatControlSummary', 'genshinCombatControlList']) {
  if (!html.includes('id="' + id + '"')) throw new Error('Missing calibrated combat control UI: ' + id);
}
if (!html.includes('detection.matches') || !html.includes('perception.combatControlSequence')) {
  throw new Error('Combat OCR sequence candidates are not rendered from perception');
}
if (!html.includes('لا تُعد المطابقة تأكيداً لهوية الزر') || !html.includes('لا تنفيذ')) {
  throw new Error('Control candidate panel must explain that OCR is unverified and non-dispatching');
}

const runtime = fs.readFileSync(path.join(__dirname, '..', 'core', 'game-agent-runtime.js'), 'utf8');
if (!runtime.includes(".filter(Boolean).join('\\n')")) {
  throw new Error('Final OCR text must join detected lines with real newline separators');
}

const resumeSection = runtime.slice(runtime.indexOf('resume: () => {'));
if (!resumeSection.includes('provider.getMonotonicTimeMs?.()') ||
    !resumeSection.includes('frameAgeMs=nowMonotonicMs-capturedAt') ||
    !resumeSection.includes('capturedAt<=pausedAtMonotonicMs') ||
    resumeSection.includes('Date.now()-capturedAt')) {
  throw new Error('Resume must compare frame and pause timestamps using Android monotonic time');
}

for (const required of [
  'combat_controls_sequence_stable_unverified',
  'match.control===action.button',
  'match.maxCenterDrift<=0.035',
  'sequenceAgeMs<=1500',
  'latestCombatFrameAt-sequence.capturedAtMs',
  'observation.combatControlSequence',
  'sequenceBoundToLatest',
  'boundFrameIdentity.dataUrl',
  "['attack','skill','burst','jump','dash'].includes(action.button)"
]) {
  if (!runtime.includes(required)) throw new Error('Missing combat dispatch guard: ' + required);
}

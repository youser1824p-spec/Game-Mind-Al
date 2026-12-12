'use strict';

const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

if (!html.includes('id="genshinCombatOcrHealthSummary"') ||
    !html.includes('id="genshinCombatOcrHealthList"')) {
  throw new Error('OCR health signal panel is missing from the Genshin dashboard');
}
if (!html.includes('signals.hpReadings') || !html.includes('signals.levelReadings')) {
  throw new Error('OCR health and level readings are not rendered separately');
}
if (!html.includes('ليست قياساً مؤكداً للصحة')) {
  throw new Error('OCR health uncertainty disclaimer is missing');
}

'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

test('Android translation overlay is declared as a non-exported service with explicit overlay permission',()=>{
  const manifest=fs.readFileSync(path.join(__dirname,'..','android','app','src','main','AndroidManifest.xml'),'utf8');
  const service=fs.readFileSync(path.join(__dirname,'..','android','app','src','main','java','ai','gamemind','overlay','GenshinTranslationOverlayService.kt'),'utf8');
  assert.match(manifest,/android\.permission\.SYSTEM_ALERT_WINDOW/);
  assert.match(manifest,/android:name="\.overlay\.GenshinTranslationOverlayService"\s+android:exported="false"/);
  assert.match(service,/Settings\.canDrawOverlays\(this\)/);
  assert.match(service,/LayoutParams\.TYPE_APPLICATION_OVERLAY/);
  assert.match(service,/private const val MAX_TEXT_CHARS = 6000/);
});

test('native overlay bridge requires permission and only shows text on an explicit OCR-panel action',()=>{
  const activity=fs.readFileSync(path.join(__dirname,'..','android','app','src','main','java','ai','gamemind','MainActivity.kt'),'utf8');
  const renderer=fs.readFileSync(path.join(__dirname,'..','core','genshin-live-ocr-overlay.js'),'utf8');
  assert.match(activity,/fun hasPermission\(\): Boolean/);
  assert.match(activity,/Settings\.canDrawOverlays\(this@MainActivity\)/);
  assert.match(activity,/fun showTranslation\(source: String, translation: String\): Boolean/);
  assert.match(activity,/source\.length > 6000 \|\| translation\.length > 6000/);
  assert.match(renderer,/عرض الترجمة فوق اللعبة/);
  assert.match(renderer,/bridge\.openPermissionSettings\(\)/);
  assert.match(renderer,/bridge\.showTranslation\(sourceLines\.join/);
});

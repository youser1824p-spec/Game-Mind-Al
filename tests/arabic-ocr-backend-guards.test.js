'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'..','android','app','src','main','java','ai','gamemind','bridge','PaddleArabicOcrBackend.kt'),'utf8');

test('Arabic OCR rejects recycled, empty, and oversized bitmaps before native inference',()=>{
  assert.match(source,/bitmap\.isRecycled \|\| bitmap\.width <= 0 \|\| bitmap\.height <= 0/);
  assert.match(source,/bitmap\.width\.toLong\(\) \* bitmap\.height\.toLong\(\) > maxImagePixels/);
  assert.match(source,/private val maxImagePixels = 16_000_000L/);
});

test('Arabic OCR releases bitmap memory even when a queued coroutine is cancelled before starting',()=>{
  assert.match(source,/val job = try \{\s*scope\.launch/);
  assert.match(source,/job\.invokeOnCompletion\s*\{ cause ->[\s\S]*?if \(!bitmap\.isRecycled\) bitmap\.recycle\(\)/);
  assert.match(source,/finally\s*\{\s*if \(!bitmap\.isRecycled\) bitmap\.recycle\(\)/);
});

test('Arabic OCR serializes native engine access and does not initialize the model until requested',()=>{
  assert.match(source,/private val mutex = Mutex\(\)/);
  assert.match(source,/mutex\.withLock/);
  assert.match(source,/val ocr = engine \?: run/);
});


test('Arabic OCR bounds queued recognition work and completes callbacks on cancellation',()=>{
  assert.match(source,/private val maxPendingRecognitions = 1/);
  assert.match(source,/val pending = pendingRecognitions\.incrementAndGet\(\)/);
  assert.match(source,/if \(pending > maxPendingRecognitions\)[\s\S]*?pendingRecognitions\.decrementAndGet\(\)[\s\S]*?onFailure\(/);
  assert.match(source,/val callbackDelivered = AtomicBoolean\(false\)/);
  assert.match(source,/catch \(cancelled: CancellationException\)[\s\S]*?deliverFailure\(IllegalStateException\("تم إلغاء تحليل OCR", cancelled\)\)/);
  assert.match(source,/job\.invokeOnCompletion \{ cause ->[\s\S]*?if \(cause is CancellationException\)[\s\S]*?deliverFailure\(IllegalStateException\("تم إلغاء تحليل OCR", cause\)\)[\s\S]*?pendingRecognitions\.decrementAndGet\(\)/);
});

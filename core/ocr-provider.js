'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GameMindOcrProvider = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const SUPPORTED_SCRIPTS = new Set(['latin', 'arabic', 'mixed', 'unknown']);

  function sortArabicLinesRightToLeft(lines) {
    const byRow = [...lines].sort((a, b) => {
      const ay = (a.normalizedBox.top + a.normalizedBox.bottom) / 2;
      const by = (b.normalizedBox.top + b.normalizedBox.bottom) / 2;
      if (Math.abs(ay - by) > 0.0001) return ay - by;
      const ax = (a.normalizedBox.left + a.normalizedBox.right) / 2;
      const bx = (b.normalizedBox.left + b.normalizedBox.right) / 2;
      return bx - ax;
    });

    const rows = [];
    for (const line of byRow) {
      const box = line.normalizedBox;
      const centerY = (box.top + box.bottom) / 2;
      const height = box.bottom - box.top;
      const row = rows[rows.length - 1];
      if (row) {
        const overlap = Math.max(0, Math.min(row.bottom, box.bottom) - Math.max(row.top, box.top));
        const overlapRatio = overlap / Math.max(0.000001, Math.min(row.height, height));
        const centerDistance = Math.abs(centerY - row.centerY);
        if (overlapRatio >= 0.35 || centerDistance <= Math.max(row.height, height) * 0.45) {
          row.lines.push(line);
          row.top = Math.min(row.top, box.top);
          row.bottom = Math.max(row.bottom, box.bottom);
          row.height = Math.max(row.height, height);
          row.centerY = row.lines.reduce((sum, item) =>
            sum + (item.normalizedBox.top + item.normalizedBox.bottom) / 2, 0) / row.lines.length;
          continue;
        }
      }
      rows.push({ lines: [line], top: box.top, bottom: box.bottom, height, centerY });
    }

    return rows.flatMap(row => row.lines.sort((a, b) => {
      const ax = (a.normalizedBox.left + a.normalizedBox.right) / 2;
      const bx = (b.normalizedBox.left + b.normalizedBox.right) / 2;
      return bx - ax;
    }));
  }

  // Matches PaddleOCR CTCLabelDecode.pred_reverse for Arabic models:
  // reverse Arabic/symbol runs while keeping Latin and numeric runs intact.
  function reverseArabicPrediction(prediction) {
    if (typeof prediction !== 'string' || !prediction) return prediction;

    // Keep combining marks attached to their base character before reversing.
    // Reversing code points independently would move Arabic tashkeel away
    // from the letter it belongs to and can change the displayed reading.
    const clusters = [];
    for (const character of prediction) {
      if (/\p{M}/u.test(character) && clusters.length) {
        clusters[clusters.length - 1] += character;
      } else {
        clusters.push(character);
      }
    }

    const parts = [];
    let latinRun = '';
    for (const cluster of clusters) {
      if (/^[A-Za-z0-9 :*./%+-]+$/.test(cluster)) {
        latinRun += cluster;
      } else {
        if (latinRun) parts.push(latinRun);
        parts.push(cluster);
        latinRun = '';
      }
    }
    if (latinRun) parts.push(latinRun);
    return parts.reverse().join('');
  }

  function normalizeResult(result, providerName) {
    if (!result || typeof result !== 'object' || !Array.isArray(result.lines)) {
      throw new TypeError('نتيجة OCR لا تطابق التنسيق الموحد');
    }
    const lines = result.lines.flatMap(line => {
      if (!line || typeof line.text !== 'string' || !line.text.trim()) return [];
      const box = line.normalizedBox;
      if (!box) return [];
      const values = [box.left, box.top, box.right, box.bottom];
      if (!values.every(Number.isFinite) ||
          box.left < 0 || box.top < 0 || box.right > 1 || box.bottom > 1 ||
          box.right <= box.left || box.bottom <= box.top) return [];
      return [{
        text: line.text.trim(),
        normalizedBox: {
          left: box.left, top: box.top, right: box.right, bottom: box.bottom
        }
      }];
    });
    const script = SUPPORTED_SCRIPTS.has(result.script) ? result.script : 'unknown';
    // Reverse only raw PaddleOCR Arabic CTC output. Other Arabic OCR providers
    // may already return logical-order text; script alone is not sufficient.
    const needsArabicCtcReverse = result.textOrder === 'paddle-arabic-ctc-visual';
    if (script === 'arabic' && needsArabicCtcReverse) {
      for (const line of lines) line.text = reverseArabicPrediction(line.text);
    }
    const orderedLines = script === 'arabic' ? sortArabicLinesRightToLeft(lines) : lines;
    const fallbackText = typeof result.text === 'string'
      ? result.text
      : orderedLines.map(line => line.text).join('\n');
    const text = script === 'arabic'
      ? (orderedLines.length
          ? orderedLines.map(line => line.text).join('\n')
          : (needsArabicCtcReverse ? reverseArabicPrediction(fallbackText) : fallbackText))
      : fallbackText;
    const capturedAtMs = Number.isSafeInteger(result.capturedAtMs) && result.capturedAtMs >= 0
      ? result.capturedAtMs
      : null;
    return {
      text,
      lines: orderedLines,
      script,
      provider: providerName,
      ...(capturedAtMs !== null ? { capturedAtMs } : {})
    };
  }

  function createOcrProvider({ providers = {}, preferred = 'latin' } = {}) {
    const entries = Object.entries(providers).filter(([, provider]) =>
      provider && typeof provider.recognizeLatestFrame === 'function'
    );
    if (!entries.length) throw new TypeError('لم يتم تسجيل أي موفر OCR صالح');
    if (!entries.some(([name]) => name === preferred)) {
      throw new TypeError('موفر OCR المفضل غير مسجل');
    }
    let preferredName = preferred;

    async function recognizeLatestFrame() {
      const ordered = [
        ...entries.filter(([name]) => name === preferredName),
        ...entries.filter(([name]) => name !== preferredName)
      ];
      let lastError;
      const attemptedProviders = new Set();
      for (const [name, provider] of ordered) {
        // A single native bridge may be registered under script aliases
        // (for example latin and arabic). Never run the same backend twice
        // as a supposed fallback for one frame.
        if (attemptedProviders.has(provider)) continue;
        attemptedProviders.add(provider);
        try {
          return normalizeResult(await provider.recognizeLatestFrame(), name);
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError || new Error('تعذر تحليل نصوص الشاشة');
    }

    function setPreferred(name) {
      if (!entries.some(([entryName]) => entryName === name)) {
        throw new Error('موفر OCR المطلوب غير متاح');
      }
      preferredName = name;
      return preferredName;
    }

    return {
      recognizeLatestFrame,
      setPreferred,
      getPreferred: () => preferredName,
      listProviders: () => entries.map(([name]) => name)
    };
  }

  return { createOcrProvider, normalizeResult, reverseArabicPrediction };
});

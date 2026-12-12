'use strict';

(function (root, factory) {
  const api = factory(
    typeof module === 'object' && module.exports ? require('./game-agent-core') : root.GameMindAgent
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GameMindAgentRuntime = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (agentCore) {
  function parsePlan(raw) {
    if (typeof raw !== 'string') throw new Error('استجابة التخطيط فارغة');
    let text = raw.trim().replace(/^\u0060{3}(?:json)?\s*/i, '').replace(/\s*\u0060{3}$/i, '');
    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (first < 0 || last <= first) throw new Error('لم يُرجع النموذج خطة JSON صالحة');
    return JSON.parse(text.slice(first, last + 1));
  }

  function parseTaskStepSuggestions(raw) {
    if(typeof raw!=='string')throw new Error('استجابة اقتراح الخطوات فارغة');
    let text=raw.trim().replace(/^\u0060{3}(?:json)?\s*/i,'').replace(/\s*\u0060{3}$/i,'');
    let parsed;
    try{parsed=JSON.parse(text);}catch(_){
      const first=text.indexOf('{'),last=text.lastIndexOf('}');
      if(first<0||last<=first)throw new Error('لم يُرجع النموذج JSON صالحاً للخطوات');
      parsed=JSON.parse(text.slice(first,last+1));
    }
    const steps=Array.isArray(parsed)?parsed:parsed&&parsed.steps;
    if(!Array.isArray(steps)||steps.length<1||steps.length>12||
       steps.some(step=>typeof step!=='string'||!step.trim()||step.trim().length>160))
      throw new Error('اقتراح الخطوات يجب أن يحتوي من خطوة واحدة إلى 12 خطوة نصية واضحة');
    return steps.map(step=>step.trim());
  }

  function extractVisibleAccessibilityText(raw) {
    let snapshot;
    try { snapshot = typeof raw === 'string' ? JSON.parse(raw) : raw; }
    catch (_) { return ''; }
    if (!snapshot || snapshot.available !== true ||
        typeof snapshot.package !== 'string' || !snapshot.package.trim() ||
        !Array.isArray(snapshot.elements) || snapshot.elements.length > 500) return '';
    return snapshot.elements.map(element => {
      if (!element || typeof element !== 'object') return '';
      return [element.text, element.description]
        .filter(value => typeof value === 'string')
        .map(value => value.trim().slice(0, 160))
        .filter(Boolean).join(' ');
    }).filter(Boolean).join(' ').slice(0, 30000);
  }

  function hasExplicitGoalCompletionEvidence(goal, visibleText) {
    const normalize = value => typeof value === 'string'
      ? value.toLocaleLowerCase().replace(/[\u200f\u200e]/g, '').replace(/[ًٌٍَُِّْـ]/g, '')
        .replace(/[\s\p{P}]+/gu, ' ').trim()
      : '';
    const objective = normalize(goal);
    const evidence = normalize(visibleText);
    if (!objective || !evidence) return false;
    const targetPhrase = objective
      .replace(/\b(?:complete|completed|finish|do|clear|the|a|an|my|our|current|active|visible|now|this|that|quest|mission|challenge|domain|achievement|for|to|in|at)\b/gu, ' ')
      .replace(/(?:أكمل|اكمل|إكمال|اكمال|إنهاء|انهاء|أنهِ|انهِ|مهمة|المهمة|مهمه|المهمه|تحدي|التحدي|مجال|المجال|إنجاز|الإنجاز|الحالية|الحالي|النشطة|النشط|الظاهرة|الظاهر|الآن|هذه|هذا|من|في|إلى|الى|على)/gu, ' ')
      .replace(/\s+/g, ' ').trim();
    const targetTokens = targetPhrase.split(' ').filter(token => token.length > 1);
    if (targetTokens.length && !targetTokens.every(token => evidence.includes(token))) return false;
    const categories = [
      {
        goal: /\b(?:quest|mission)\b|مهم(?:ة|ه)/,
        markers: ['quest completed', 'mission completed', 'تم إكمال المهمة', 'اكتملت المهمة', 'اكتملت المهمه']
      },
      {
        goal: /\bchallenge\b|تحدي/,
        markers: ['challenge completed', 'challenge complete', 'تم إكمال التحدي', 'اكتمل التحدي', 'اكتملت التحديات']
      },
      {
        goal: /\bdomain\b|مجال/,
        markers: ['domain completed', 'domain challenge completed', 'تم إكمال المجال', 'اكتمل المجال']
      },
      {
        goal: /\bachievement\b|إنجاز/,
        markers: ['achievement unlocked', 'achievement completed', 'تم فتح الإنجاز', 'تم الحصول على الإنجاز']
      }
    ];
    return categories.some(category =>
      category.goal.test(objective) &&
      category.markers.some(marker => evidence.includes(normalize(marker)))
    );
  }

  function classifyTaskProgressChange(goal, previousText, currentText) {
    const normalize = value => typeof value === 'string'
      ? value.toLocaleLowerCase().replace(/[\u200f\u200e]/g, '')
        .replace(/[ًٌٍَُِّْـ]/g, '').normalize('NFKC')
        .replace(/[\s\p{P}\p{S}]+/gu, ' ').trim()
      : '';
    const current = normalize(currentText);
    const previous = normalize(previousText);
    if (!current) return {status:'unknown',verified:false,reason:'لا يوجد نص OCR صالح للمقارنة.'};
    if (!previous) return {status:'initial_observation',verified:false,reason:'هذه أول ملاحظة؛ لا يوجد مشهد سابق للمقارنة.'};
    if (current === previous) return {status:'same_scene',verified:false,reason:'لم يتغير النص المرئي؛ لا يُستنتج تقدم.'};
    const ignored = new Set(['find','get','reach','go','to','the','a','an','complete','finish','open','visit','collect',
      'ابحث','اعثر','اذهب','الوصول','إلى','الى','عن','أكمل','اكمل','إنهاء','انهاء','افتح','اجمع','زر']);
    const terms = normalize(goal).split(' ').filter(term=>term.length>1&&!ignored.has(term));
    const currentTerms = new Set(current.split(' '));
    if (terms.length && terms.every(term=>currentTerms.has(term))) {
      return {status:'objective_text_signal_unverified',verified:false,
        reason:'ظهر نص يطابق كلمات الهدف؛ هذه إشارة OCR غير مؤكدة وليست إثباتاً للتقدم أو الإنجاز.'};
    }
    return {status:'text_changed_unconfirmed',verified:false,
      reason:'تغير نص OCR؛ لا يثبت ذلك وحده تغير الموقع أو إحراز تقدم في الهدف.'};
  }

  function assessMinimapIdentity(identity, frameCapturedAtMs, nowMs) {
    const validMapId=Number.isInteger(identity?.mapId)&&identity.mapId>=0||
      typeof identity?.mapId==='string'&&identity.mapId.trim().length>0;
    const validIdentity=!!identity&&typeof identity==='object'&&validMapId&&
      typeof identity.region==='string'&&identity.region.trim().length>0&&
      typeof identity.floor==='string'&&identity.floor.trim().length>0;
    const validFrame=Number.isFinite(frameCapturedAtMs)&&frameCapturedAtMs>0&&
      Number.isFinite(nowMs)&&nowMs>=frameCapturedAtMs&&nowMs-frameCapturedAtMs<=1500;
    if(!validIdentity)return {status:'map_identity_incomplete',mapId:null,region:null,floor:null,
      verified:false,canGuideMovement:false,reason:'يلزم تعريف الخريطة والمنطقة والطابق في المعايرة قبل ربط مرشحات المواقع.'};
    if(!validFrame)return {status:'minimap_frame_stale_or_invalid',mapId:identity.mapId,
      region:identity.region.trim(),floor:identity.floor.trim(),verified:false,canGuideMovement:false,
      reason:'إطار الخريطة غير صالح أو قديم؛ لا تستخدمه لتقدير الموقع.'};
    return {status:'calibrated_map_identity_available',mapId:identity.mapId,
      region:identity.region.trim(),floor:identity.floor.trim(),verified:false,canGuideMovement:false,
      reason:'هوية المعايرة متاحة فقط؛ لا تثبت موقع اللاعب ولا تسمح بالحركة.'};
  }

  function classifyOcrSceneState(beforeText, afterText) {
    const normalize = value => typeof value === 'string'
      ? value.toLocaleLowerCase().replace(/[\s\u200f\u200e]+/g, ' ').trim()
      : '';
    const after = normalize(afterText);
    const before = normalize(beforeText);
    if (!after) return 'unknown';
    const lines = after.split(/[\n\r]+/).map(line => line.trim()).filter(Boolean);
    const exact = patterns => lines.some(line => patterns.some(pattern => pattern.test(line)));
    if (exact([
      /^loading(?:[ .…]*)$/, /^please wait(?:[ .…]*)$/,
      /^جار(?:ي)? التحميل(?:[ .…]*)$/, /^يرجى الانتظار(?:[ .…]*)$/
    ])) return 'loading';
    if (exact([
      /^(?:claim reward|reward obtained|rewards|obtained|collect reward|treasure obtained)$/,
      /^(?:استلام المكافأة|تم الحصول على المكافأة|المكافآت|استلم المكافأة|تم الحصول على الكنز)$/
    ])) return 'reward';
    if (exact([
      /^(?:choose your response|what will you do\?|select a dialogue option|click to continue|talk)$/,
      /^(?:اختر ردك|ماذا ستفعل\؟|اختر خيار الحوار|اضغط للمتابعة|تحدث)$/
    ])) return 'dialogue';
    if (exact([
      /^(?:main menu|settings|select server|start game|resume game|exit game|wish|character archive)$/,
      /^(?:القائمة الرئيسية|الإعدادات|اختيار الخادم|بدء اللعبة|استئناف اللعبة|الخروج من اللعبة|الأمنيات|أرشيف الشخصيات)$/
    ])) return 'menu';
    if (exact([
      /^(?:elemental skill|elemental burst|switch character|character switch|defeat all opponents|remaining opponents:?\s*\d+|wave \d+\s*\/\s*\d+)$/,
      /^(?:المهارة العنصرية|الانفجار العنصري|تبديل الشخصية|اهزم جميع الخصوم|الخصوم المتبقون:?\s*\d+|الموجة \d+\s*\/\s*\d+)$/
    ])) return 'combat';
    if (exact([
      /^(?:quest completed|challenge completed|domain challenge completed|commission completed|achievement unlocked)$/,
      /^(?:اكتملت المهمة|اكتمل التحدي|اكتمل تحدي الدهليز|اكتملت العمولة|تم فتح إنجاز)$/
    ])) return 'completion_text_unverified';
    if (exact([
      /^(?:adventure rank|teleport waypoint|statue of the seven|open world|exploration progress)$/,
      /^(?:رتبة المغامرة|نقطة انتقال|تمثال السبعة|العالم المفتوح|تقدم الاستكشاف)$/
    ])) return 'exploration_signal_unverified';
    if (before && before === after) return 'same_scene';
    if (before && before !== after) return 'text_changed';
    return 'unknown';
  }

  function classifyCombatUiState(ocrText) {
    const normalize = value => typeof value === 'string'
      ? value.toLocaleLowerCase().replace(/[\s\u200f\u200e]+/g, ' ').trim()
      : '';
    const lines = (typeof ocrText === 'string' ? ocrText : '')
      .split(/[\n\r]+/).map(normalize).filter(Boolean);
    const has = patterns => lines.some(line => patterns.some(pattern => pattern.test(line)));
    if (has([
      /^(?:challenge completed|opponents defeated|all opponents defeated|ley line disorder|challenge failed)$/,
      /^(?:اكتمل التحدي|تمت هزيمة جميع الخصوم|هُزم جميع الخصوم|فشل التحدي)$/
    ])) return { status:'combat_result_screen', confidence:'explicit_text', verified:false };
    if (has([
      /^(?:retry|leave domain|claim reward|continue challenge)$/,
      /^(?:إعادة المحاولة|مغادرة الدهليز|استلام المكافأة|متابعة التحدي)$/
    ])) return { status:'combat_choice_visible', confidence:'explicit_text', verified:false };
    // In active encounters the objective text may remain on screen alongside
    // the actual combat controls. Prefer the control state, but never over a result/choice.
    if (has([
      /^(?:normal attack|attack|elemental skill|skill|elemental burst|burst|switch character|character switch|jump|dash|sprint)$/,
      /^(?:الهجوم العادي|الهجوم|هجوم عادي|المهارة العنصرية|المهارة|الانفجار العنصري|الانفجار|تبديل الشخصية|القفز|الاندفاع)$/
    ])) return { status:'combat_controls_visible', confidence:'explicit_text', verified:false };
    if (has([
      /^(?:defeat all opponents|defeat the opponents|remaining opponents:?\s*\d+|wave \d+\s*\/\s*\d+)$/,
      /^(?:اهزم جميع الخصوم|اقض على جميع الخصوم|الخصوم المتبقون:?\s*\d+|الموجة \d+\s*\/\s*\d+)$/
    ])) return { status:'combat_objective_visible', confidence:'explicit_text', verified:false };
    return { status:'unknown', confidence:'insufficient_ocr', verified:false };
  }

  function assessCombatCompletionEvidence(ocrText, enemySequence) {
    const lines=(typeof ocrText==='string'?ocrText:'').split(/[\n\r]+/).map(line=>
      line.toLocaleLowerCase().replace(/[\s\u200f\u200e]+/g,' ').trim()).filter(Boolean);
    const explicitResultText=lines.some(line=>[
      'challenge completed','opponents defeated','all opponents defeated','challenge failed',
      'اكتمل التحدي','تمت هزيمة جميع الخصوم','هزم جميع الخصوم','فشل التحدي'
    ].includes(line));
    const resultChoiceVisible=lines.some(line=>[
      'retry','leave domain','claim reward','continue challenge',
      'إعادة المحاولة','مغادرة الدهليز','استلام المكافأة','متابعة التحدي'
    ].includes(line));
    const stableZeroCount=!!enemySequence&&
      enemySequence.status==='count_signal_stable_across_frames'&&
      enemySequence.zeroCountSignal===true;
    const finalWaveSignal=!!enemySequence&&
      enemySequence.waveAssessment&&
      enemySequence.waveAssessment.status==='wave_signal_stable'&&
      enemySequence.waveAssessment.readings.length>=3&&
      enemySequence.waveAssessment.readings.every(item=>item&&
        item.wave===item.totalWaves);
    const candidate=explicitResultText&&resultChoiceVisible;
    return {
      status:candidate?'result_screen_candidate_needs_user_review':
        explicitResultText?'result_text_only_unconfirmed':
        resultChoiceVisible?'result_choice_only_unconfirmed':
        stableZeroCount||finalWaveSignal?'combat_end_indicators_unconfirmed':'no_completion_evidence',
      evidence:{
        explicitResultText,
        resultChoiceVisible,
        stableZeroCount,
        finalWaveSignal
      },
      independentEvidenceCount:[explicitResultText,resultChoiceVisible,stableZeroCount,finalWaveSignal]
        .filter(Boolean).length,
      verified:false,
      challengeCompleted:false,
      canAutoSelectResult:false,
      requiresUserReview:candidate,
      reason:'هذه مؤشرات OCR ورصد متزامن غير مؤكدة؛ لا تُثبت اكتمال التحدي ولا تختَر المكافأة أو الخروج أو إعادة المحاولة تلقائياً.'
    };
  }

  function classifyCombatActionGate(combatUiState, sceneState='unknown', combatControlSequence=null) {
    const status=combatUiState&&typeof combatUiState.status==='string'
      ?combatUiState.status:'unknown';
    if(status==='combat_result_screen')
      return {status:'hold_result_screen',allowGameInput:false,requiresUserReview:true,
        reason:'ظهرت مؤشرات شاشة نتائج؛ لا تختَر متابعة أو إعادة محاولة تلقائياً.'};
    if(status==='combat_choice_visible')
      return {status:'hold_choice_screen',allowGameInput:false,requiresUserReview:true,
        reason:'ظهرت خيارات قتال؛ اترك اختيارها للمستخدم.'};
    if(status==='combat_objective_visible')
      return {status:'objective_visible_unverified',allowGameInput:false,requiresUserReview:true,
        reason:'نص الهدف ظاهر فقط ولا يثبت حالة الخصوم؛ أوقف إدخال اللعبة حتى يراجع المستخدم الحالة.'};
    if(status==='combat_controls_visible') {
      const stableSequence=combatControlSequence&&
        combatControlSequence.status==='persistent_candidates_unverified'&&
        combatControlSequence.framesUsed>=3&&
        Number.isFinite(combatControlSequence.capturedAtMs)&&
        Array.isArray(combatControlSequence.matches)&&
        combatControlSequence.matches.some(match=>
          ['attack','skill','burst','jump','dash'].includes(match?.control)&&
          match.status==='persistent_unverified'&&match.framesObserved>=3);
      return stableSequence
        ? {status:'combat_controls_sequence_stable_unverified',allowGameInput:true,requiresUserReview:false,
            reason:'تسميات أزرار القتال ومعايرتها استمرت عبر ثلاثة إطارات حديثة؛ يسمح فقط بفعل يطابق الزر نفسه ويعاد التحقق منه قبل الإرسال.'}
        : {status:'controls_visible_unverified',allowGameInput:false,requiresUserReview:false,
            reason:'تسميات أزرار القتال ظاهرة دون تسلسل ثابت مطابق للمعايرة؛ لا يُسمح بالإدخال.'};
    }
    if(status==='unknown'&&sceneState==='exploration_signal_unverified')
      return {status:'exploration_input_allowed_with_action_validation',allowGameInput:true,requiresUserReview:false,
        reason:'إشارة استكشاف صريحة فقط؛ تبقى كل حركة أو تفاعل خاضعة لمعايرة المستخدم والتحقق المستقل وحدود الإجراء.'};
    return {status:'combat_state_unknown',allowGameInput:false,requiresUserReview:false,
      reason:'حالة القتال أو الاستكشاف غير واضحة؛ يلزم رصد جديد دون إدخال يغيّر اللعبة.'};
  }

  function classifyCombatStatusSignals(ocrText) {
    const lines = (typeof ocrText === 'string' ? ocrText : '')
      .split(/[\n\r]+/).map(line=>line.trim()).filter(Boolean);
    const hpPattern = /^(?:hp|health|الحياة|الصحة)\s*[:：]?\s*(\d{1,3})(?:\s*%)?$/i;
    const levelPattern = /^(?:lv\.?|level|مستوى)\s*(\d{1,3})$/i;
    const hpReadings = [];
    const levelReadings = [];
    for (const line of lines) {
      const hp = line.match(hpPattern);
      if (hp && Number(hp[1]) >= 0 && Number(hp[1]) <= 100) {
        hpReadings.push({ text:line, value:Number(hp[1]), unit:line.includes('%')?'percent':'numeric_label' });
      }
      const level = line.match(levelPattern);
      if (level && Number(level[1]) >= 1 && Number(level[1]) <= 120) {
        levelReadings.push({ text:line, level:Number(level[1]) });
      }
    }
    return {
      status:hpReadings.length?'explicit_hp_text_visible':levelReadings.length?'combat_level_text_visible':'unknown',
      hpReadings:hpReadings.slice(0,8),
      levelReadings:levelReadings.slice(0,8),
      healthEstimate:null,
      verified:false,
      reason:hpReadings.length
        ? 'قراءة نصية صريحة فقط؛ لا تمثل قياساً بصرياً لشريط الصحة.'
        : levelReadings.length
          ? 'تم رصد نص مستوى فقط؛ لا توجد قراءة موثوقة للصحة.'
          : 'لا توجد قراءة نصية صريحة للصحة أو المستوى.'
    };
  }

  function analyzeCalibratedHealthBars(imageData, regions) {
    if (!imageData || !Number.isInteger(imageData.width) || !Number.isInteger(imageData.height) ||
        imageData.width < 1 || imageData.height < 1 || !imageData.data ||
        imageData.data.length !== imageData.width * imageData.height * 4 ||
        !Array.isArray(regions)) {
      return { status:'unavailable', bars:[], verified:false };
    }
    const bars = [];
    for (const region of regions.slice(0,4)) {
      if (!region || !['player','enemy'].includes(region.role) ||
          ![region.left,region.top,region.right,region.bottom].every(Number.isFinite) ||
          region.left < 0 || region.top < 0 || region.right > 1 || region.bottom > 1 ||
          region.right <= region.left || region.bottom <= region.top) continue;
      const x0=Math.floor(region.left*imageData.width), x1=Math.ceil(region.right*imageData.width);
      const y0=Math.floor(region.top*imageData.height), y1=Math.ceil(region.bottom*imageData.height);
      const width=x1-x0, height=y1-y0;
      if(width<8||height<3||width>imageData.width||height>imageData.height)continue;
      const sampleTop=y0+Math.floor(height*0.2), sampleBottom=Math.max(sampleTop+1,y1-Math.floor(height*0.2));
      let matched=0,total=0;
      const columns=[];
      for(let x=x0;x<x1;x++){
        let columnMatched=0,columnTotal=0;
        for(let y=sampleTop;y<sampleBottom;y++){
          const index=(y*imageData.width+x)*4;
          const red=imageData.data[index],green=imageData.data[index+1],blue=imageData.data[index+2],alpha=imageData.data[index+3];
          if(alpha<160)continue;
          columnTotal++;total++;
          const colored=region.role==='player'
            ? green>65&&green>red*1.18&&green>blue*1.08
            : red>75&&red>green*1.2&&red>blue*1.12;
          if(colored){columnMatched++;matched++;}
        }
        columns.push(columnTotal?columnMatched/columnTotal:null);
      }
      if(total<width*2)continue;
      const colorCoverage=matched/total;
      const active=columns.map(value=>value!==null&&value>=0.55);
      let firstEmpty=active.indexOf(false);
      if(firstEmpty<0)firstEmpty=width;
      const laterActive=active.slice(firstEmpty).filter(Boolean).length;
      const leadingActive=active.slice(0,Math.min(3,width)).filter(Boolean).length;
      const initialColumns=Math.min(3,width);
      const consistentStart=leadingActive>=Math.ceil(initialColumns*0.67);
      const noInternalIslands=laterActive<=Math.max(1,Math.floor(width*0.03));
      const fillExtentEstimate=consistentStart&&noInternalIslands
        ?Number((firstEmpty/width).toFixed(3)):null;
      bars.push({role:region.role,
        normalizedRegion:{left:region.left,top:region.top,right:region.right,bottom:region.bottom,
          centerX:Number(((region.left+region.right)/2).toFixed(5)),
          centerY:Number(((region.top+region.bottom)/2).toFixed(5))},
        colorCoverage:Number(colorCoverage.toFixed(3)),
        fillExtentEstimate,fillExtentStatus:fillExtentEstimate===null?'ambiguous_color_pattern':'approximate_left_to_right_extent',
        sampledPixels:total,matchedPixels:matched,verified:false,
        interpretation:'امتداد اللون تقدير تقريبي داخل منطقة معايرة فقط؛ لا يساوي نسبة الصحة المؤكدة.'});
    }
    return {status:bars.length?'calibrated_color_regions_analyzed':'no_valid_calibrated_regions',
      bars,verified:false};
  }

  function assessEnemyCombatState(ocrText, healthBarAnalysis) {
    const lines=(typeof ocrText==='string'?ocrText:'').split(/[\n\r]+/).map(line=>line.trim()).filter(Boolean);
    const countPattern=/^(?:remaining opponents|opponents remaining|الخصوم المتبقون|الخصوم المتبقية)\s*[:：]?\s*(\d{1,2})$/i;
    const readings=[];
    for(const line of lines){
      const match=line.match(countPattern);
      if(match&&Number(match[1])>=0&&Number(match[1])<=99)
        readings.push({text:line,count:Number(match[1])});
    }
    const uniqueCounts=[...new Set(readings.map(item=>item.count))];
    const enemyBars=healthBarAnalysis&&Array.isArray(healthBarAnalysis.bars)
      ?healthBarAnalysis.bars.filter(bar=>bar&&bar.role==='enemy'):[];
    return {
      status:uniqueCounts.length===1?'enemy_count_signal_visible':
        uniqueCounts.length>1?'ambiguous_enemy_count':
        enemyBars.length?'enemy_bar_region_observed':'enemy_state_unknown',
      opponentCount:uniqueCounts.length===1?uniqueCounts[0]:null,
      countReadings:readings.slice(0,6),
      calibratedEnemyBarRegions:enemyBars.length,
      enemyBarSignals:enemyBars.map(bar=>({
        colorCoverage:Number.isFinite(bar.colorCoverage)?bar.colorCoverage:null,
        fillExtentEstimate:Number.isFinite(bar.fillExtentEstimate)?bar.fillExtentEstimate:null,
        fillExtentStatus:bar.fillExtentStatus||'unknown',
        normalizedRegion:bar.normalizedRegion&&[bar.normalizedRegion.left,bar.normalizedRegion.top,
          bar.normalizedRegion.right,bar.normalizedRegion.bottom,bar.normalizedRegion.centerX,
          bar.normalizedRegion.centerY].every(Number.isFinite)
          ?{left:bar.normalizedRegion.left,top:bar.normalizedRegion.top,
            right:bar.normalizedRegion.right,bottom:bar.normalizedRegion.bottom,
            centerX:bar.normalizedRegion.centerX,centerY:bar.normalizedRegion.centerY}:null
      })),
      targetRegionCandidates:enemyBars.map(bar=>bar.normalizedRegion).filter(region=>
        region&&[region.left,region.top,region.right,region.bottom,region.centerX,region.centerY].every(Number.isFinite))
        .slice(0,4),
      targetAlignmentStatus:enemyBars.length?'manual_enemy_bar_region_candidate':'no_enemy_target_region',
      targetAlignmentVerified:false,
      canGuideCamera:false,
      countStatus:uniqueCounts.length===1?'explicit_count_text_unverified':
        uniqueCounts.length>1?'conflicting_count_text':'count_not_visible',
      verified:false,
      canGuideCombat:false,
      reason:'عدد الخصوم من OCR إشارة نصية غير مؤكدة؛ ومناطق أشرطة الخصوم معايرة يدوية ولا تثبت عدد الخصوم أو هويتهم أو حالتهم.'
    };
  }

  function classifyCombatWaveSignal(ocrText) {
    const lines=(typeof ocrText==='string'?ocrText:'').split(/[\n\r]+/).map(line=>line.trim()).filter(Boolean);
    const patterns=[
      /^(?:wave|round)\s*(\d{1,2})\s*\/\s*(\d{1,2})$/i,
      /^(?:الموجة|الجولة)\s*(\d{1,2})\s*\/\s*(\d{1,2})$/i
    ];
    const readings=[];
    for(const line of lines){
      for(const pattern of patterns){
        const match=line.match(pattern);
        if(match){
          const current=Number(match[1]),total=Number(match[2]);
          if(current>=1&&total>=1&&current<=total&&total<=30)
            readings.push({text:line,current,total});
          break;
        }
      }
    }
    const unique=[...new Set(readings.map(item=>item.current+'/'+item.total))];
    return {
      status:unique.length===1?'wave_signal_visible':
        unique.length>1?'conflicting_wave_signals':'wave_signal_not_visible',
      wave:unique.length===1?readings[0].current:null,
      totalWaves:unique.length===1?readings[0].total:null,
      readings:readings.slice(0,5),
      verified:false,
      canConfirmChallengeCompletion:false
    };
  }

  function summarizeEnemyCombatSequence(frameResults,{maxFrameGapMs=750}={}) {
    const unavailable={opponentCount:null,stableAcrossFrames:false,verified:false,canGuideCombat:false};
    if(!Array.isArray(frameResults)||frameResults.length<3)
      return {status:'insufficient_frames',framesUsed:Array.isArray(frameResults)?frameResults.length:0,...unavailable};
    if(!Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0||maxFrameGapMs>5000)
      return {status:'invalid_frame_gap_limit',framesUsed:frameResults.length,...unavailable};
    const ordered=frameResults.every((frame,index)=>frame&&Number.isFinite(frame.capturedAtMs)&&
      (index===0||frame.capturedAtMs>frameResults[index-1].capturedAtMs));
    if(!ordered)return {status:'invalid_frame_sequence',framesUsed:frameResults.length,...unavailable};
    const gaps=frameResults.slice(1).map((frame,index)=>frame.capturedAtMs-frameResults[index].capturedAtMs);
    if(gaps.some(gap=>gap>maxFrameGapMs))
      return {status:'stale_frame_sequence',framesUsed:frameResults.length,...unavailable};
    const generationFields=frameResults.map(frame=>Object.prototype.hasOwnProperty.call(frame,'captureGeneration'));
    if(generationFields.some(Boolean)&&!generationFields.every(Boolean))
      return {status:'invalid_capture_generation_sequence',framesUsed:frameResults.length,...unavailable};
    const generations=frameResults.map(frame=>frame.captureGeneration);
    if(generationFields.every(Boolean)){
      const allLegacy=generations.every(value=>value===null);
      if(!allLegacy&&generations.some(value=>!Number.isSafeInteger(value)||value<0))
        return {status:'invalid_capture_generation_sequence',framesUsed:frameResults.length,...unavailable};
      if(!allLegacy&&generations.some(value=>value!==generations[0]))
        return {status:'capture_generation_changed',framesUsed:frameResults.length,...unavailable};
    }
    const frameTexts=frameResults.map(frame=>Array.isArray(frame.lines)
      ?frame.lines.map(line=>line&&typeof line.text==='string'?line.text:'').join('\n'):'');
    const assessments=frameTexts.map(text=>assessEnemyCombatState(text,{bars:[]}));
    const waveAssessments=frameTexts.map(classifyCombatWaveSignal);
    const waveValues=waveAssessments.map(item=>item.status==='wave_signal_visible'
      ?{wave:item.wave,total:item.totalWaves}:null);
    const visibleWaves=waveValues.filter(Boolean);
    const distinctWaves=[...new Set(visibleWaves.map(item=>item.wave+'/'+item.total))];
    const waveProgression=visibleWaves.length>=2&&visibleWaves.some((item,index)=>
      index>0&&item.total===visibleWaves[index-1].total&&item.wave>visibleWaves[index-1].wave);
    const waveAssessment={
      status:waveProgression?'wave_progression_signal':
        distinctWaves.length>1?'wave_signal_changed_or_conflicted':
        visibleWaves.length===frameResults.length&&distinctWaves.length===1?'wave_signal_stable':
        visibleWaves.length?'wave_signal_temporarily_missing':'wave_signal_absent',
      readings:waveAssessments.map(item=>item.status==='wave_signal_visible'
        ?{wave:item.wave,totalWaves:item.totalWaves}:null),
      framesUsed:frameResults.length,
      progressionObserved:waveProgression,
      verified:false,
      canConfirmChallengeCompletion:false,
      reason:'تغير رقم الموجة مؤشر انتقال محتمل فقط؛ لا يثبت هزيمة الموجة السابقة أو اكتمال التحدي.'
    };
    const counts=assessments.map(item=>item.opponentCount);
    const visibleCountPath=counts.filter(value=>Number.isInteger(value));
    const countTransitions=[];
    for(let index=1;index<visibleCountPath.length;index++){
      const from=visibleCountPath[index-1],to=visibleCountPath[index];
      if(from!==to)countTransitions.push({from,to,direction:to<from?'decreasing':'increasing'});
    }
    const countTrend=countTransitions.length===0
      ?(visibleCountPath.length>=2?'approximately_stable':'not_measurable')
      :countTransitions.every(item=>item.direction==='decreasing')?'decreasing'
      :countTransitions.every(item=>item.direction==='increasing')?'increasing'
      :'changing_or_noisy';
    const allVisible=counts.every(value=>Number.isInteger(value));
    const sameCount=allVisible&&counts.every(value=>value===counts[0]);
    const anyVisible=counts.some(value=>Number.isInteger(value));
    const anyMissing=counts.some(value=>!Number.isInteger(value));
    const conflicting=assessments.some(item=>item.status==='ambiguous_enemy_count')||
      (allVisible&&!sameCount);
    const status=sameCount?'count_signal_stable_across_frames':
      conflicting?'count_signal_changed_or_conflicted':
      anyVisible&&anyMissing?'count_signal_temporarily_missing':
      'count_signal_absent';
    return {
      status,
      opponentCount:sameCount?counts[0]:null,
      frameCounts:counts,
      visibleCountPath:visibleCountPath.slice(0,8),
      countTransitions:countTransitions.slice(0,7),
      countTrend,
      waveAssessment,
      framesUsed:frameResults.length,
      stableAcrossFrames:sameCount,
      possibleTemporaryOcclusion:anyVisible&&anyMissing,
      zeroCountSignal:sameCount&&counts[0]===0,
      verified:false,
      canGuideCombat:false,
      reason:'اختفاء نص العدد قد ينتج عن حجب مؤقت أو فشل OCR؛ وحتى تكرار الصفر لا يثبت هزيمة الخصوم أو انتهاء القتال.'
    };
  }

  function matchCombatControlLabels(ocrLines, calibration, { maxDistance = 0.16, ambiguityMargin = 0.035 } = {}) {
    const labels = [
      { control:'attack', patterns:[/^(?:attack|normal attack|الهجوم|هجوم عادي)$/i] },
      { control:'skill', patterns:[/^(?:elemental skill|skill|المهارة العنصرية|المهارة)$/i] },
      { control:'burst', patterns:[/^(?:elemental burst|burst|الانفجار العنصري|الانفجار)$/i] },
      { control:'jump', patterns:[/^(?:jump|القفز)$/i] },
      { control:'dash', patterns:[/^(?:dash|sprint|الاندفاع)$/i] },
      { control:'interact', patterns:[/^(?:interact|talk|التفاعل|تحدث)$/i] }
    ];
    if (!Array.isArray(ocrLines) || !calibration || !calibration.controls ||
        !Number.isFinite(maxDistance) || maxDistance <= 0 || maxDistance > 0.3 ||
        !Number.isFinite(ambiguityMargin) || ambiguityMargin < 0 || ambiguityMargin >= maxDistance) {
      return { status:'unavailable', matches:[], verified:false, canDispatch:false };
    }
    const candidates = [];
    for (const line of ocrLines) {
      if (!line || typeof line.text !== 'string' || !line.normalizedBox) continue;
      const box = line.normalizedBox;
      if (![box.left,box.top,box.right,box.bottom].every(Number.isFinite) ||
          box.left < 0 || box.top < 0 || box.right > 1 || box.bottom > 1 ||
          box.right <= box.left || box.bottom <= box.top) continue;
      const label = labels.find(item => item.patterns.some(pattern => pattern.test(line.text.trim())));
      if (!label) continue;
      const point = calibration.controls[label.control];
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
          point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) continue;
      const center = { x:(box.left+box.right)/2, y:(box.top+box.bottom)/2 };
      const distance = Math.hypot(center.x-point.x,center.y-point.y);
      if (distance > maxDistance) continue;
      const alternatives = Object.entries(calibration.controls)
        .filter(([name,value]) => name !== label.control && value &&
          Number.isFinite(value.x) && Number.isFinite(value.y))
        .map(([name,value]) => ({control:name,distance:Math.hypot(center.x-value.x,center.y-value.y)}))
        .sort((a,b)=>a.distance-b.distance);
      const competingControl = alternatives[0] && distance+ambiguityMargin>=alternatives[0].distance
        ? alternatives[0].control : null;
      candidates.push({ control:label.control, text:line.text, distance,
        competingControl, status:competingControl?'ambiguous':'label_near_calibrated_point',
        ambiguityReason:competingControl?'near_another_calibrated_control':null,
        verified:false, canDispatch:false });
    }
    const counts = new Map();
    for (const item of candidates) counts.set(item.control,(counts.get(item.control)||0)+1);
    const matches = candidates.map(item => {
      if (counts.get(item.control)>1) return { ...item, status:'ambiguous',
        ambiguityReason:'multiple_ocr_labels_for_same_control' };
      return item;
    });
    const ambiguousCount = matches.filter(item=>item.status==='ambiguous').length;
    return { status:matches.length?(ambiguousCount?'ambiguous_candidates':'candidates_found'):'no_matching_labels',
      matches, verified:false, canDispatch:false };
  }

  function analyzeCombatControlSequence(frameResults, calibration, {
    minFrames = 3, maxAgeMs = 1500, maxFrameGapMs = 750,
    nowCapturedAtMs = Date.now(), maxCenterDrift = 0.035
  } = {}) {
    const unavailable={status:'unavailable',matches:[],verified:false,canDispatch:false,framesUsed:0};
    if(!Array.isArray(frameResults)||!Number.isInteger(minFrames)||minFrames<2||
       !Number.isFinite(maxAgeMs)||maxAgeMs<1||!Number.isFinite(maxFrameGapMs)||maxFrameGapMs<1||
       !Number.isFinite(nowCapturedAtMs)||!Number.isFinite(maxCenterDrift)||maxCenterDrift<0||
       maxCenterDrift>0.15)return unavailable;
    const frames=frameResults.slice(-Math.max(minFrames,frameResults.length));
    if(frames.length<minFrames)return {...unavailable,status:'insufficient_frames'};
    let previousTimestamp=-Infinity;
    for(const frame of frames){
      if(!frame||!Number.isFinite(frame.capturedAtMs)||frame.capturedAtMs<=previousTimestamp||
         nowCapturedAtMs-frame.capturedAtMs<0||nowCapturedAtMs-frame.capturedAtMs>maxAgeMs||
         frame.capturedAtMs-previousTimestamp>maxFrameGapMs&&previousTimestamp!==-Infinity||
         !Array.isArray(frame.lines))return {...unavailable,status:'stale_or_invalid_sequence'};
      previousTimestamp=frame.capturedAtMs;
    }
    const generationFields=frames.map(frame=>Object.prototype.hasOwnProperty.call(frame,'captureGeneration'));
    if(generationFields.some(Boolean)&&!generationFields.every(Boolean))
      return {...unavailable,status:'invalid_capture_generation_sequence'};
    const generations=frames.map(frame=>frame.captureGeneration);
    if(generationFields.every(Boolean)){
      const allLegacy=generations.every(value=>value===null);
      if(!allLegacy&&generations.some(value=>!Number.isSafeInteger(value)||value<0))
        return {...unavailable,status:'invalid_capture_generation_sequence'};
      if(!allLegacy&&generations.some(value=>value!==generations[0]))
        return {...unavailable,status:'capture_generation_changed'};
    }
    const perFrame=frames.map(frame=>matchCombatControlLabels(frame.lines,calibration));
    if(perFrame.some(result=>result.status==='unavailable'))
      return {...unavailable,status:'invalid_frame_detection'};
    const first=perFrame[0].matches;
    const stable=[];
    for(const candidate of first){
      if(candidate.status==='ambiguous')continue;
      const centerFor=(frameIndex,control)=>{
        const match=perFrame[frameIndex].matches.find(item=>item.control===control&&item.text.trim().toLowerCase()===candidate.text.trim().toLowerCase()&&item.status!=='ambiguous');
        if(!match)return null;
        const line=frames[frameIndex].lines.find(item=>item&&item.text===match.text&&item.normalizedBox);
        if(!line)return null;
        const box=line.normalizedBox;
        return {x:(box.left+box.right)/2,y:(box.top+box.bottom)/2};
      };
      const centers=frames.map((_,index)=>centerFor(index,candidate.control));
      if(centers.some(center=>!center))continue;
      const drift=Math.max(...centers.map(center=>Math.hypot(center.x-centers[0].x,center.y-centers[0].y)));
      if(drift>maxCenterDrift)continue;
      stable.push({control:candidate.control,text:candidate.text,framesObserved:frames.length,
        maxCenterDrift:Number(drift.toFixed(4)),status:'persistent_unverified',
        verified:false,canDispatch:false});
    }
    return {status:stable.length?'persistent_candidates_unverified':'no_persistent_candidates',
      matches:stable,framesUsed:frames.length,verified:false,canDispatch:false,
      capturedAtMs:frames[frames.length-1].capturedAtMs,
      reason:'استمرار تسمية OCR عبر إطارات حديثة يقلل التذبذب فقط؛ لا يثبت هوية الزر ولا يسمح بتنفيذ لمس.'};
  }

  async function captureCombatControlSequence(provider, calibration, {
    minFrames = 3, maxAttempts = 8, now = () => Date.now()
  } = {}) {
    const unavailable={status:'insufficient_frames',matches:[],framesUsed:0,verified:false,canDispatch:false};
    if(!provider||typeof provider.recognizeLatestFrame!=='function'||
       typeof provider.getLatestFrameDataUrl!=='function'||
       typeof provider.getLatestFrameCapturedAtMs!=='function'||
       !Number.isInteger(minFrames)||minFrames<2||!Number.isInteger(maxAttempts)||
       maxAttempts<minFrames||maxAttempts>20)return {...unavailable,status:'unavailable'};
    const frames=[];
    let lastTimestamp=-Infinity;
    let sequenceGeneration=null;
    const readGeneration=()=>{
      if(typeof provider.getCaptureContextGeneration!=='function')return null;
      const value=provider.getCaptureContextGeneration();
      return Number.isSafeInteger(value)&&value>=0?value:NaN;
    };
    for(let attempt=0;attempt<maxAttempts&&frames.length<minFrames;attempt++){
      if(attempt>0)await new Promise(resolve=>setTimeout(resolve,100));
      const beforeUrl=provider.getLatestFrameDataUrl();
      const beforeAt=Number(provider.getLatestFrameCapturedAtMs());
      const beforeGeneration=readGeneration();
      if(Number.isNaN(beforeGeneration))return {...unavailable,status:'invalid_capture_generation',framesUsed:frames.length};
      if(!beforeUrl||!Number.isFinite(beforeAt)||beforeAt<=lastTimestamp)continue;
      if(sequenceGeneration!==null&&beforeGeneration!==sequenceGeneration)
        return {...unavailable,status:'capture_generation_changed',framesUsed:frames.length};
      let ocr;
      try{ocr=await provider.recognizeLatestFrame();}catch(_){continue;}
      const afterUrl=provider.getLatestFrameDataUrl();
      const afterAt=Number(provider.getLatestFrameCapturedAtMs());
      const afterGeneration=readGeneration();
      if(Number.isNaN(afterGeneration))return {...unavailable,status:'invalid_capture_generation',framesUsed:frames.length};
      if(beforeGeneration!==afterGeneration||(sequenceGeneration!==null&&afterGeneration!==sequenceGeneration))
        return {...unavailable,status:'capture_generation_changed',framesUsed:frames.length};
      if(beforeUrl!==afterUrl||beforeAt!==afterAt||!Array.isArray(ocr?.lines))continue;
      if(sequenceGeneration===null)sequenceGeneration=afterGeneration;
      frames.push({dataUrl:afterUrl,capturedAtMs:afterAt,captureGeneration:afterGeneration,lines:ocr.lines});
      lastTimestamp=afterAt;
    }
    if(frames.length<minFrames)return {...unavailable,status:'insufficient_distinct_frames',framesUsed:frames.length};
    const currentUrl=provider.getLatestFrameDataUrl();
    const currentAt=Number(provider.getLatestFrameCapturedAtMs());
    const currentGeneration=readGeneration();
    if(Number.isNaN(currentGeneration))return {...unavailable,status:'invalid_capture_generation',framesUsed:frames.length};
    if(currentGeneration!==sequenceGeneration)
      return {...unavailable,status:'capture_generation_changed',framesUsed:frames.length};
    if(currentUrl!==frames[frames.length-1].dataUrl||currentAt!==frames[frames.length-1].capturedAtMs)
      return {...unavailable,status:'stale_sequence',framesUsed:frames.length};
    const controlSequence=analyzeCombatControlSequence(frames,calibration,{
      minFrames,nowCapturedAtMs:currentAt
    });
    const finalFrame=frames[frames.length-1];
    return {...controlSequence,enemySequenceAssessment:summarizeEnemyCombatSequence(frames),
      frameDataUrl:finalFrame.dataUrl,frameCapturedAtMs:finalFrame.capturedAtMs,
      captureGeneration:finalFrame.captureGeneration,lines:finalFrame.lines};
  }

  function parseTraversalVisionAssessment(raw, frameCapturedAtMs, captureGeneration) {
    const unavailable = reason => ({
      status: 'unavailable',
      movementMode: 'unknown',
      climbableSurface: 'uncertain',
      surfaceContact: 'uncertain',
      staminaStatus: 'uncertain',
      staminaFraction: null,
      ledgeState: 'uncertain',
      evidence: '',
      frameCapturedAtMs: Number.isSafeInteger(frameCapturedAtMs) ? frameCapturedAtMs : null,
      captureGeneration: Number.isSafeInteger(captureGeneration) ? captureGeneration : null,
      verified: false,
      canGuideMovement: false,
      reason
    });
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 20000) {
      return unavailable('لا توجد نتيجة رؤية صالحة لتقييم حالة الحركة والتسلق.');
    }
    let value;
    try { value = JSON.parse(raw.trim()); } catch (_) {
      return unavailable('نتيجة الرؤية ليست JSON مطابقاً لمخطط الحركة؛ لا يمكن اعتمادها.');
    }
    const enums = {
      movementMode: ['grounded', 'walking', 'running', 'sprinting', 'climbing', 'jumping', 'falling', 'landing', 'airborne', 'swimming', 'gliding', 'unknown'],
      climbableSurface: ['yes', 'no', 'uncertain'],
      surfaceContact: ['contact', 'not_contact', 'uncertain'],
      staminaStatus: ['high', 'medium', 'low', 'critical', 'not_visible', 'uncertain'],
      ledgeState: ['approaching_edge', 'at_ledge', 'ledge_cleared', 'no_ledge', 'uncertain']
    };
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        value.schemaVersion !== 1 ||
        Object.entries(enums).some(([key, allowed]) =>
          key === 'ledgeState' && value[key] === undefined ? false : !allowed.includes(value[key])) ||
        typeof value.sceneSummary !== 'string' || !value.sceneSummary.trim() || value.sceneSummary.length > 400 ||
        typeof value.evidence !== 'string' || !value.evidence.trim() || value.evidence.length > 240 ||
        !(value.staminaFraction === null ||
          (Number.isFinite(value.staminaFraction) && value.staminaFraction >= 0 && value.staminaFraction <= 1)) ||
        (value.staminaStatus === 'not_visible' && value.staminaFraction !== null)) {
      return unavailable('حقول تقييم الحركة أو التحمل غير مكتملة أو خارج الحدود.');
    }
    const facing = value.characterFacing;
    const facingDirections = ['up','up_right','right','down_right','down','down_left','left','up_left','unclear'];
    const characterFacingCandidate = facing && typeof facing === 'object' && !Array.isArray(facing) &&
      ['visible','not_visible','uncertain'].includes(facing.status) &&
      facingDirections.includes(facing.screenDirection) &&
      Number.isFinite(facing.confidence) && facing.confidence >= 0 && facing.confidence <= 1 &&
      typeof facing.evidence === 'string' && facing.evidence.length <= 160 &&
      (facing.status !== 'visible' || (facing.screenDirection !== 'unclear' && facing.evidence.trim()))
      ? {
          status:facing.status,
          screenDirection:facing.status === 'visible' ? facing.screenDirection : 'unclear',
          confidence:facing.status === 'visible' ? Number(facing.confidence.toFixed(3)) : 0,
          evidence:facing.evidence.trim(),
          frameCapturedAtMs:Number.isSafeInteger(frameCapturedAtMs) ? frameCapturedAtMs : null,
          captureGeneration:Number.isSafeInteger(captureGeneration) ? captureGeneration : null,
          coordinateSpace:'screen_image',
          verified:false,
          worldHeadingAvailable:false,
          playerIdentityVerified:false,
          canGuideMovement:false
        }
      : {
          status:'unavailable',screenDirection:'unclear',confidence:0,evidence:'',
          frameCapturedAtMs:Number.isSafeInteger(frameCapturedAtMs) ? frameCapturedAtMs : null,
          captureGeneration:Number.isSafeInteger(captureGeneration) ? captureGeneration : null,
          coordinateSpace:'screen_image',verified:false,worldHeadingAvailable:false,
          playerIdentityVerified:false,canGuideMovement:false
        };
    return {
      status: 'visual_traversal_candidate_unverified',
      sceneSummary: value.sceneSummary.trim(),
      characterFacingCandidate,
      movementMode: value.movementMode,
      climbableSurface: value.climbableSurface,
      surfaceContact: value.surfaceContact,
      staminaStatus: value.staminaStatus,
      staminaFraction: value.staminaFraction,
      ledgeState: enums.ledgeState.includes(value.ledgeState) ? value.ledgeState : 'uncertain',
      evidence: value.evidence.trim(),
      frameCapturedAtMs: Number.isSafeInteger(frameCapturedAtMs) ? frameCapturedAtMs : null,
      captureGeneration: Number.isSafeInteger(captureGeneration) ? captureGeneration : null,
      verified: false,
      canGuideMovement: false,
      reason: 'هذا تقدير بصري من إطار واحد؛ لا يثبت ملامسة سطح قابل للتسلق أو نسبة التحمل، ولا يسمح وحده بإرسال الحركة.'
    };
  }

  function parseCombatVisionAssessment(raw, frameCapturedAtMs, captureGeneration) {
    const unavailable = reason => ({
      status:'unavailable',targets:[],frameCapturedAtMs:Number.isSafeInteger(frameCapturedAtMs)?frameCapturedAtMs:null,
      captureGeneration:Number.isSafeInteger(captureGeneration)?captureGeneration:null,
      verified:false,canGuideCamera:false,canGuideCombat:false,reason
    });
    if(typeof raw!=='string'||!raw.trim()||raw.length>20000)
      return unavailable('لا توجد نتيجة رؤية صالحة لتحديد مناطق الخصوم.');
    let value;
    try{value=JSON.parse(raw.trim());}catch(_){return unavailable('نتيجة الرؤية ليست JSON صالحاً.');}
    if(!value||typeof value!=='object'||Array.isArray(value)||value.schemaVersion!==1||
       !Array.isArray(value.enemyTargets)||value.enemyTargets.length>4)
      return unavailable('قائمة أهداف الرؤية غير مطابقة للمخطط.');
    const targets=[];
    for(const item of value.enemyTargets){
      if(!item||typeof item!=='object'||Array.isArray(item)||
         ![item.left,item.top,item.right,item.bottom,item.confidence].every(Number.isFinite)||
         item.left<0||item.top<0||item.right>1||item.bottom>1||
         item.right<=item.left||item.bottom<=item.top||item.confidence<0||item.confidence>1||
         typeof item.evidence!=='string'||!item.evidence.trim()||item.evidence.length>160)
        return unavailable('إحدى مناطق الخصوم المرشحة خارج الحدود أو ناقصة.');
      targets.push({region:{left:item.left,top:item.top,right:item.right,bottom:item.bottom,
        centerX:Number(((item.left+item.right)/2).toFixed(5)),
        centerY:Number(((item.top+item.bottom)/2).toFixed(5))},
        confidence:Number(item.confidence.toFixed(3)),evidence:item.evidence.trim(),verified:false});
    }
    return {status:targets.length?'enemy_body_regions_visual_candidates':'no_enemy_body_visible',
      targets,frameCapturedAtMs:Number.isSafeInteger(frameCapturedAtMs)?frameCapturedAtMs:null,
      captureGeneration:Number.isSafeInteger(captureGeneration)?captureGeneration:null,
      verified:false,canGuideCamera:false,canGuideCombat:false,
      reason:'مناطق الجسم تقديرات نموذج الرؤية من إطار واحد؛ لا تثبت هوية العدو أو استمرارية الهدف ولا تسمح وحدها بتوجيه الكاميرا أو القتال.'};
  }


  function summarizeEnemyTargetSequence(history) {
    const frames=Array.isArray(history)?history.slice(-3):[];
    const base={status:'insufficient_distinct_frames',framesUsed:frames.length,
      persistentTargets:[],verified:false,canGuideCamera:false,canGuideCombat:false,
      reason:'يلزم ظهور متكرر ومتقارب زمنياً لجسم الخصم في ثلاثة إطارات؛ النتيجة مرشح بصري فقط.'};
    if(frames.length<3)return base;
    const first=frames[0],last=frames[2];
    if(!frames.every((frame,index)=>frame&&
      frame.status==='enemy_body_regions_visual_candidates'&&
      Number.isSafeInteger(frame.frameCapturedAtMs)&&Number.isSafeInteger(frame.captureGeneration)&&
      frame.captureGeneration===first.captureGeneration&&
      (index===0||(frame.frameCapturedAtMs>frames[index-1].frameCapturedAtMs&&
        frame.frameCapturedAtMs-frames[index-1].frameCapturedAtMs<=1000))))
      return {...base,status:'discontinuous_or_missing_target_frames'};
    if(last.frameCapturedAtMs-first.frameCapturedAtMs>2200)
      return {...base,status:'stale_target_sequence'};
    const iou=(a,b)=>{
      const left=Math.max(a.left,b.left),top=Math.max(a.top,b.top);
      const right=Math.min(a.right,b.right),bottom=Math.min(a.bottom,b.bottom);
      const intersection=Math.max(0,right-left)*Math.max(0,bottom-top);
      const areaA=(a.right-a.left)*(a.bottom-a.top),areaB=(b.right-b.left)*(b.bottom-b.top);
      const union=areaA+areaB-intersection;
      return union>0?intersection/union:0;
    };
    const tracks=frames[0].targets.map(target=>({regions:[target.region],confidences:[target.confidence]}));
    for(let frameIndex=1;frameIndex<frames.length;frameIndex++){
      const unused=new Set(frames[frameIndex].targets.map((_,index)=>index));
      for(const track of tracks){
        if(track.regions.length!==frameIndex)continue;
        let best=-1,bestScore=0;
        for(const candidateIndex of unused){
          const score=iou(track.regions[track.regions.length-1],frames[frameIndex].targets[candidateIndex].region);
          if(score>bestScore){bestScore=score;best=candidateIndex;}
        }
        if(best>=0&&bestScore>=0.20){
          const match=frames[frameIndex].targets[best];
          track.regions.push(match.region);track.confidences.push(match.confidence);unused.delete(best);
        }
      }
    }
    const persistentTargets=tracks.filter(track=>track.regions.length===3).slice(0,4).map(track=>({
      region:track.regions[2],framesObserved:3,
      meanConfidence:Number((track.confidences.reduce((a,b)=>a+b,0)/3).toFixed(3)),
      verified:false
    }));
    return {status:persistentTargets.length?'repeated_enemy_body_region_candidates':'no_persistent_enemy_body_match',
      framesUsed:3,firstFrameCapturedAtMs:first.frameCapturedAtMs,lastFrameCapturedAtMs:last.frameCapturedAtMs,
      captureGeneration:first.captureGeneration,persistentTargets,verified:false,canGuideCamera:false,canGuideCombat:false,
      reason:'تطابق مكاني تقريبي لصناديق جسم الخصم عبر ثلاثة إطارات فقط؛ لا يثبت هوية الهدف أو موضعه في العالم ولا يسمح بتوجيه الكاميرا أو القتال.'};
  }

  function assessCharacterFacingTemporalConsensus(history) {
    const frames = Array.isArray(history) ? history.slice(-3) : [];
    const reject = (status, reason) => ({
      status, framesUsed:frames.length, screenDirection:'unclear', confidence:0,
      firstFrameCapturedAtMs:null,lastFrameCapturedAtMs:null,captureGeneration:null,
      coordinateSpace:'screen_image',verified:false,worldHeadingAvailable:false,
      playerIdentityVerified:false,canGuideMovement:false,reason
    });
    if (frames.length < 3) return reject('insufficient_distinct_frames',
      'يلزم ثلاثة إطارات مختلفة قبل تقييم ثبات اتجاه الشخصية داخل الشاشة.');
    const first=frames[0],last=frames[2];
    if(!frames.every((frame,index)=>
      frame && frame.status==='visual_traversal_candidate_unverified' &&
      Number.isSafeInteger(frame.frameCapturedAtMs) &&
      Number.isSafeInteger(frame.captureGeneration) &&
      frame.captureGeneration===first.captureGeneration &&
      (index===0 || (frame.frameCapturedAtMs>frames[index-1].frameCapturedAtMs &&
        frame.frameCapturedAtMs-frames[index-1].frameCapturedAtMs<=1500)) &&
      frame.characterFacingCandidate &&
      frame.characterFacingCandidate.frameCapturedAtMs===frame.frameCapturedAtMs &&
      frame.characterFacingCandidate.captureGeneration===frame.captureGeneration &&
      frame.characterFacingCandidate.coordinateSpace==='screen_image' &&
      frame.characterFacingCandidate.verified===false &&
      frame.characterFacingCandidate.canGuideMovement===false
    )) return reject('discontinuous_or_unbound_sequence',
      'مرشحات الاتجاه ليست مرتبطة بإطاراتها أو بجيل الالتقاط نفسه.');
    if(last.frameCapturedAtMs-first.frameCapturedAtMs>3000)
      return reject('stale_sequence','تجاوزت إطارات اتجاه الشخصية نافذة الزمن المسموحة.');
    const candidates=frames.map(frame=>frame.characterFacingCandidate);
    if(!candidates.every(candidate=>candidate.status==='visible' &&
      ['up','up_right','right','down_right','down','down_left','left','up_left'].includes(candidate.screenDirection) &&
      Number.isFinite(candidate.confidence) && candidate.confidence>=0.6))
      return reject('insufficient_visible_facing_evidence',
        'لم يظهر اتجاه الشخصية بوضوح كافٍ في الإطارات الثلاثة.');
    const directions=candidates.map(candidate=>candidate.screenDirection);
    if(!directions.every(direction=>direction===directions[0]))
      return reject('conflicting_screen_facing_candidates',
        'اتجاه الشخصية المرصود يختلف بين الإطارات؛ لا يمكن تلخيصه بثقة.');
    const confidence=Number((candidates.reduce((sum,candidate)=>sum+candidate.confidence,0)/3).toFixed(3));
    return {
      status:'repeated_screen_facing_candidate',framesUsed:3,
      screenDirection:directions[0],confidence,
      firstFrameCapturedAtMs:first.frameCapturedAtMs,lastFrameCapturedAtMs:last.frameCapturedAtMs,
      captureGeneration:first.captureGeneration,coordinateSpace:'screen_image',
      verified:false,worldHeadingAvailable:false,playerIdentityVerified:false,canGuideMovement:false,
      reason:'ثبات اتجاه مرئي داخل صورة الشاشة عبر ثلاثة إطارات؛ لا يحدد اتجاه العالم ولا يثبت هوية اللاعب ولا يسمح بالحركة.'
    };
  }

  function assessTraversalTemporalConsensus(history) {
    const frames = Array.isArray(history) ? history.slice(-3) : [];
    const base = {
      status: 'insufficient_distinct_frames',
      framesUsed: frames.length,
      movementMode: 'unknown',
      climbableSurface: 'uncertain',
      surfaceContact: 'uncertain',
      staminaStatus: 'uncertain',
      staminaFraction: null,
      ledgeState: 'uncertain',
      ledgeTransitionCandidate: false,
      staminaTrend: 'unknown',
      verified: false,
      canGuideMovement: false,
      reason: 'يلزم توافق ثلاثة إطارات حديثة ومختلفة؛ هذه النتيجة تشخيصية ولا تفتح التحكم.'
    };
    if (frames.length < 3) return base;
    const first = frames[0];
    const last = frames[2];
    if (!frames.every((frame, index) =>
      frame && frame.status === 'visual_traversal_candidate_unverified' &&
      Number.isSafeInteger(frame.frameCapturedAtMs) &&
      Number.isSafeInteger(frame.captureGeneration) &&
      frame.captureGeneration === first.captureGeneration &&
      (index === 0 || frame.frameCapturedAtMs > frames[index - 1].frameCapturedAtMs &&
        frame.frameCapturedAtMs - frames[index - 1].frameCapturedAtMs <= 1500)
    )) return {...base, status:'discontinuous_sequence', reason:'الإطارات ليست متتابعة أو تنتمي إلى جلسات التقاط مختلفة.'};
    if (last.frameCapturedAtMs - first.frameCapturedAtMs > 3000)
      return {...base, status:'stale_sequence', reason:'تجاوزت سلسلة الرصد نافذة الزمن المسموحة.'};
    const sameMode = frames.every(frame => frame.movementMode === first.movementMode);
    const climbingConfirmedVisually = sameMode && first.movementMode === 'climbing' &&
      frames.every(frame => frame.climbableSurface === 'yes' && frame.surfaceContact === 'contact');
    const groundedRepeated = sameMode && first.movementMode === 'grounded';
    const fractions = frames.map(frame => frame.staminaFraction);
    const staminaTrend = fractions.every(Number.isFinite)
      ? (fractions[2] < fractions[0] - 0.05 ? 'decreasing' :
         fractions[2] > fractions[0] + 0.05 ? 'increasing_or_noisy' : 'approximately_stable')
      : 'not_measurable';
    const ledgeStates = frames.map(frame => frame.ledgeState || 'uncertain');
    const ledgeTransitionStatus =
      ledgeStates.every(state => state === 'approaching_edge') ? 'approach_persisting' :
      ledgeStates.every(state => state === 'at_ledge') ? 'ledge_contact_persisting' :
      ledgeStates[0] === 'approaching_edge' && ledgeStates[2] === 'at_ledge'
        ? 'approach_to_ledge_candidate' :
      ledgeStates[1] === 'at_ledge' && ledgeStates[2] === 'ledge_cleared' &&
        ['grounded','airborne'].includes(last.movementMode) &&
        last.surfaceContact === 'not_contact'
        ? 'ledge_cleared_candidate' :
      ledgeStates.includes('uncertain') ? 'ledge_state_uncertain' : 'mixed_ledge_observations';
    return {
      status: climbingConfirmedVisually ? 'repeated_climbing_visual_candidate' :
        groundedRepeated ? 'repeated_grounded_visual_candidate' :
        sameMode ? 'repeated_mode_candidate' : 'conflicting_mode_observations',
      framesUsed: 3,
      firstFrameCapturedAtMs: first.frameCapturedAtMs,
      lastFrameCapturedAtMs: last.frameCapturedAtMs,
      frameEvidence: frames.map(frame => ({
        frameCapturedAtMs: frame.frameCapturedAtMs,
        captureGeneration: frame.captureGeneration
      })),
      captureGeneration: first.captureGeneration,
      movementMode: sameMode ? first.movementMode : 'unknown',
      observedMovementModes: frames.map(frame => frame.movementMode),
      transitionFrom: sameMode ? null : first.movementMode,
      transitionTo: sameMode ? null : last.movementMode,
      climbableSurface: climbingConfirmedVisually ? 'yes' : 'uncertain',
      surfaceContact: climbingConfirmedVisually ? 'contact' : 'uncertain',
      staminaStatus: last.staminaStatus,
      staminaFraction: last.staminaFraction,
      ledgeState: last.ledgeState || 'uncertain',
      observedLedgeStates: ledgeStates,
      ledgeTransitionStatus,
      ledgeTransitionCandidate: ledgeTransitionStatus === 'approach_to_ledge_candidate' ||
        ledgeTransitionStatus === 'ledge_cleared_candidate',
      ledgeClearedCandidate: ledgeTransitionStatus === 'ledge_cleared_candidate',
      staminaTrend,
      verified: false,
      canGuideMovement: false,
      reason: 'توافق بصري متكرر فقط؛ لا يثبت هوية اللاعب أو قابلية السطح فعلياً أو سلامة المسار، ولا يسمح وحده بإرسال الحركة.'
    };
  }

  function classifyTraversalMovementState(temporal) {
    const base = {state:'unknown',stable:false,transitionCandidate:false,verified:false,canGuideMovement:false,
      reason:'لا توجد ثلاثة إطارات متوافقة لتصنيف وضع الحركة.'};
    if (!temporal || temporal.framesUsed !== 3) return base;
    // Ledge approach/clearance is a traversal transition even when the
    // character's broad movement mode remains unchanged across all frames.
    if (temporal.ledgeTransitionCandidate === true ||
        ['approach_persisting','approach_to_ledge_candidate','ledge_contact_persisting','ledge_cleared_candidate'].includes(temporal.ledgeTransitionStatus)) {
      return {...base,state:'ledge_transition_candidate',transitionCandidate:true,
        ledgeTransitionStatus:temporal.ledgeTransitionStatus || 'unspecified',
        reason:'رُصد انتقال محتمل عند حافة؛ أوقف الحركة مؤقتاً وأعد الرصد قبل متابعة المسار.'};
    }
    const allowedModes = new Set(['grounded','walking','running','sprinting','climbing','jumping','falling','landing','airborne','swimming','gliding']);
    const observedModes = Array.isArray(temporal.observedMovementModes)
      ? temporal.observedMovementModes.filter(mode => allowedModes.has(mode)) : [];
    const transitionPath = observedModes.filter((mode,index) => index === 0 || mode !== observedModes[index - 1]);
    if (temporal.status === 'conflicting_mode_observations' || transitionPath.length > 1) {
      return {...base,state:'movement_transition_candidate',transitionCandidate:true,
        transitionFrom:transitionPath[0] || temporal.transitionFrom || null,
        transitionTo:transitionPath[transitionPath.length - 1] || temporal.transitionTo || null,
        transitionPath,
        observedMovementModes:observedModes,
        reason:'تغير وضع الحركة داخل تسلسل الإطارات؛ سُجل مسار الانتقال كاملاً حتى عند العودة إلى الوضع الأول، لكنه يظل غير مؤكد.'};
    }
    if (temporal.status === 'repeated_climbing_visual_candidate' && temporal.movementMode === 'climbing')
      return {...base,state:'climbing_candidate',stable:true,
        reason:'تسلق مرصود بصرياً عبر ثلاثة إطارات؛ لا يثبت هوية اللاعب أو أمان المسار.'};
    if (temporal.status === 'repeated_grounded_visual_candidate' && temporal.movementMode === 'grounded')
      return {...base,state:'grounded_candidate',stable:true,
        reason:'حركة أرضية مرصودة بصرياً؛ لا تمنح تصريحاً للحركة.'};
    if (temporal.status === 'repeated_mode_candidate') {
      const stableStates = {
        walking:['walking_candidate','حالة مشي مرصودة بصرياً؛ لا تمنح إذناً بالحركة.'],
        running:['running_candidate','حالة جري مرصودة بصرياً؛ لا تمنح إذناً بالحركة.'],
        sprinting:['sprinting_candidate','حالة ركض سريع مرصودة بصرياً؛ لا تمنح إذناً بالحركة.'],
        jumping:['jumping_candidate','حالة قفز مرصودة بصرياً؛ لا تثبت نجاح القفز أو مسار الهبوط.'],
        falling:['falling_candidate','حالة سقوط مرصودة بصرياً؛ لا تستنتج نقطة الهبوط.'],
        gliding:['gliding_candidate','حالة طيران شراعي مرصودة بصرياً؛ لا تثبت الارتفاع أو سلامة المسار.'],
        airborne:['airborne_candidate','حالة هوائية مرصودة بصرياً؛ لا تستنتج الهبوط أو نجاح القفز دون دليل إضافي.'],
        swimming:['swimming_candidate','حالة سباحة مرصودة بصرياً؛ لا تستنتج عمق الماء أو سلامة المسار.']
      };
      if (temporal.movementMode === 'landing')
        return {...base,state:'landing_transition_candidate',transitionCandidate:true,
          reason:'رُصدت حالة هبوط محتملة؛ أوقف الإدخال وأعد الرصد قبل متابعة الحركة.'};
      const candidate = stableStates[temporal.movementMode];
      if (candidate)
        return {...base,state:candidate[0],stable:true,reason:candidate[1]};
    }
    return base;
  }
  function assessTraversalSafetyPolicy(temporal, movementState) {
    if (movementState && movementState.transitionCandidate === true) {
      return {decision:'pause_during_transition',forceWait:true,cautiousMovement:false,
        reason:'تغير وضع الحركة بين الإطارات؛ أوقف أوامر الحركة والكاميرا مؤقتاً حتى يستقر الرصد.'};
    }
    if (!temporal || temporal.verified === true || temporal.canGuideMovement === true) {
      return {decision:'observe_only',forceWait:false,reason:'لا توجد مصادقة مستقلة تسمح بسياسة حركة.'};
    }
    const repeatedClimbing = temporal.status === 'repeated_climbing_visual_candidate' &&
      temporal.framesUsed === 3 && temporal.movementMode === 'climbing';
    if (!repeatedClimbing) {
      return {decision:'observe_only',forceWait:false,reason:'لا يوجد رصد متكرر كافٍ لوضع التسلق.'};
    }
    const fraction = temporal.staminaFraction;
    const critical = temporal.staminaStatus === 'critical' ||
      (Number.isFinite(fraction) && fraction <= 0.12);
    if (critical) {
      return {
        decision:'stop_movement_and_reobserve',
        forceWait:true,
        cautiousMovement:false,
        reason:'ظهر مؤشر بصري متكرر على التسلق مع تحمل حرج؛ أوقف إصدار أوامر حركة جديدة مؤقتاً وأعد الرصد.'
      };
    }
    const lowOrFalling = temporal.staminaStatus === 'low' ||
      temporal.staminaTrend === 'decreasing' ||
      (Number.isFinite(fraction) && fraction <= 0.3);
    if (lowOrFalling) {
      return {
        decision:'stop_movement_and_reobserve',
        forceWait:true,
        cautiousMovement:false,
        reason:'التحمل منخفض أو يتناقص أثناء التسلق؛ أوقف أوامر الإدخال وأعد الرصد حتى يتحسن الاحتياطي ويستقر اتجاهه.'
      };
    }
    return {
      decision:'continue_observation_only',
      forceWait:false,
      cautiousMovement:false,
      reason:'حالة التسلق مرصودة بصرياً، لكن هوية اللاعب وسلامة المسار غير موثقتين؛ لا تمنح إذناً بالحركة.'
    };
  }

  function createGameMindAgentRuntime({
    provider,
    gameName = 'اللعبة المحددة',
    goal = '',
    onStateChange = () => {},
    maxActionsPerSession = 25,
    touchActions,
    getCalibration = () => null,
    isInputArmed = () => false,
    useVision = false,
    onTaskProgressChange = () => {},
    onPerception = () => {},
    onInputDisarm = () => {}
  } = {}) {
    if (!touchActions || typeof touchActions.dispatch !== 'function' ||
        typeof getCalibration !== 'function' || typeof isInputArmed !== 'function' ||
        typeof onTaskProgressChange !== 'function') {
      throw new TypeError('طبقة اللمس المعاير أو بوابة الموافقة غير متصلة');
    }
    if (!provider || typeof provider.generateText !== 'function' ||
        typeof provider.recognizeLatestFrame !== 'function' ||
        typeof provider.getLatestFrameDataUrl !== 'function' ||
        typeof provider.executeGameAction !== 'function') {
      throw new TypeError('موفر Android لا يدعم متطلبات وكيل اللعب');
    }

    let lastActionFeedback = { status: 'none', detail: 'لم ينفذ الوكيل إجراءً بعد' };
    let lastObservedOcrText = '';
    let lastGestureCompletedAtMs = null;
    let pausedAtMonotonicMs = null;
    let currentGoal = typeof goal === 'string' ? goal.trim() : '';
    const visitedMapCandidateIds = new Set();
    let latestMapCandidateIds = new Set();
    const taskEvidence = [];
    const recentSessionContext = [];
    let lastTaskProgressText = '';
    let lastTaskProgressSignal = {status:'unknown',verified:false,reason:'لم تبدأ الملاحظة بعد.'};
    let taskSteps = [];
    let suggestedTaskSteps = [];
    let taskSuggestionRequestId = 0;
    let taskCompletionVerified = false;
    let traversalHistory = [];
    let enemyTargetHistory = [];
    const emitTaskProgress = () => {
      try { onTaskProgressChange(getTaskProgress()); } catch (_) {}
    };
    const addTaskEvidence = entry => {
      if (!entry || typeof entry.type !== 'string') return;
      const item = {
        type: entry.type,
        source: entry.source || 'runtime',
        capturedAtMs: Number.isFinite(entry.capturedAtMs) ? entry.capturedAtMs : null
      };
      if (typeof entry.summary === 'string') item.summary = entry.summary.slice(0,240);
      if (Array.isArray(entry.markerIds)) item.markerIds = entry.markerIds
        .filter(id=>typeof id==='string'&&id.length<=120).slice(0,10);
      if(typeof entry.stepId==='string')item.stepId=entry.stepId;
      if(typeof entry.stepLabel==='string')item.stepLabel=entry.stepLabel.slice(0,160);
      if(Array.isArray(entry.candidateRankings))item.candidateRankings=entry.candidateRankings.slice(0,10).map(value=>({
        markerId:String(value.markerId||'').slice(0,120),
        score:Number.isFinite(value.score)?value.score:0,
        status:String(value.status||'unknown').slice(0,80),
        reasons:Array.isArray(value.reasons)?value.reasons.filter(x=>typeof x==='string').slice(0,6):[]
      }));
      taskEvidence.push(item);
      if (taskEvidence.length > 50) taskEvidence.shift();
      emitTaskProgress();
    };
    const getTaskProgress = () => ({
      goal: currentGoal,
      status: taskCompletionVerified ? 'completion_verified' : 'in_progress',
      completionVerified: taskCompletionVerified,
      steps: taskSteps.map(step=>({...step})),
      suggestedSteps:[...suggestedTaskSteps],
      stepCounts: {
        total:taskSteps.length,
        pending:taskSteps.filter(step=>step.status==='pending').length,
        userConfirmed:taskSteps.filter(step=>step.status==='user_confirmed').length,
        verified:taskSteps.filter(step=>step.status==='verified').length
      },
      observationCount: taskEvidence.filter(item=>item.type==='observation').length,
      candidateSuggestionCount: taskEvidence.filter(item=>item.type==='map_candidates')
        .reduce((total,item)=>total+(Array.isArray(item.markerIds)?item.markerIds.length:0),0),
      confirmedVisitedCount: visitedMapCandidateIds.size,
      recentContext:recentSessionContext.slice(-6).map(item=>({...item,mapCandidateIds:[...item.mapCandidateIds]})),
      progressSignal:{...lastTaskProgressSignal},
      evidence: taskEvidence.map(item=>({...item,markerIds:item.markerIds?[...item.markerIds]:undefined}))
    });
    const readFrameIdentity=()=>{
      if(typeof provider.getLatestFrameDataUrl!=='function'||
         typeof provider.getLatestFrameCapturedAtMs!=='function')return null;
      const dataUrl=provider.getLatestFrameDataUrl();
      const capturedAtMs=Number(provider.getLatestFrameCapturedAtMs());
      if(!dataUrl||!Number.isFinite(capturedAtMs)||capturedAtMs<=0)return null;
      let captureGeneration=null;
      if(typeof provider.getCaptureContextGeneration==='function'){
        captureGeneration=provider.getCaptureContextGeneration();
        if(!Number.isSafeInteger(captureGeneration)||captureGeneration<0)return null;
      }
      return {dataUrl,capturedAtMs,captureGeneration};
    };
    const sameFrameIdentity=(left,right)=>!!left&&!!right&&
      left.dataUrl===right.dataUrl&&left.capturedAtMs===right.capturedAtMs&&
      left.captureGeneration===right.captureGeneration;
    const suggestTaskSteps = async ({signal}={}) => {
      if(agent.getStatus().state!==agentCore.STATES.STOPPED)
        return {available:false,reason:'أوقف الوكيل قبل إنشاء اقتراح جديد.'};
      if(!currentGoal)return {available:false,reason:'حدد هدفاً واضحاً أولاً.'};
      const requestedGoal=currentGoal;
      const requestId=++taskSuggestionRequestId;
      suggestedTaskSteps=[];
      emitTaskProgress();
      try{
        if(typeof provider.getLatestFrameDataUrl!=='function'||
           typeof provider.getLatestFrameCapturedAtMs!=='function'||
           typeof provider.recognizeLatestFrame!=='function')
          throw new Error('لا يمكن اقتراح خطوات مرتبطة بالشاشة دون مزود إطار وOCR متاح.');
        const frameBefore=readFrameIdentity();
        if(!frameBefore)throw new Error('لا توجد لقطة شاشة حديثة ذات توقيت وجلسة التقاط موثوقين؛ افتح مراقبة الشاشة أولاً.');
        const ocr=await provider.recognizeLatestFrame({signal});
        const frameAfter=readFrameIdentity();
        if(!sameFrameIdentity(frameBefore,frameAfter))
          throw new Error('تغيرت صورة الشاشة أو جلسة التقاطها أثناء قراءة السياق؛ أعد طلب الاقتراح بعد استقرار الإطار.');
        const capturedAtAfter=frameAfter.capturedAtMs;
        const visibleText=typeof ocr?.text==='string'?ocr.text.trim().slice(0,6000):'';
        if(!visibleText)throw new Error('لم يُستخرج نص واضح من الشاشة الحالية؛ لن أخمّن سياق المهمة.');
        const sceneState=classifyOcrSceneState('',visibleText);
        let visualDescription='';
        let visionUsed=false;
        const visionEnabled=typeof useVision==='function'?useVision()===true:useVision===true;
        if(visionEnabled){
          if(typeof provider.isVisionReady!=='function'||provider.isVisionReady()!==true)
            throw new Error('الرؤية متعددة الوسائط مفعلة لكن نموذج الرؤية غير جاهز؛ حمّل mmproj المتوافق أولاً.');
          if(typeof provider.analyzeLatestFrame!=='function')
            throw new Error('موفر الرؤية متعدد الوسائط غير متاح لاقتراح الخطوات.');
          visualDescription=await provider.analyzeLatestFrame(
            'صف العناصر والأيقونات والمشهد الظاهر في لقطة Genshin Impact فقط. ميّز ما تراه بوضوح عما لا يمكن تحديده. لا تخمّن النصوص أو المواقع أو المتطلبات، ولا تقترح إجراءات.',
            {signal}
          );
          if(typeof visualDescription!=='string'||!visualDescription.trim()||visualDescription.length>12000)
            throw new Error('وصف الرؤية غير صالح أو فارغ؛ لم تُنشأ اقتراحات.');
          if(provider.isVisionReady()!==true)
            throw new Error('فُقدت جاهزية نموذج الرؤية أثناء تحليل لقطة المهمة.');
          const frameAfterVision=readFrameIdentity();
          if(!sameFrameIdentity(frameAfter,frameAfterVision))
            throw new Error('تغيرت صورة الشاشة أو جلسة التقاطها أثناء تحليل الرؤية؛ أعد طلب الاقتراح بعد استقرار الإطار.');
          visionUsed=true;
        }
        const boundedSuggestionContext = {
          recentObservations: recentSessionContext.slice(-6).map(item => ({
            capturedAtMs: Number.isFinite(item?.capturedAtMs) ? item.capturedAtMs : null,
            sceneState: String(item?.sceneState || 'unknown').slice(0, 40),
            textSummary: String(item?.textSummary || '').slice(0, 160),
            visualSummary: String(item?.visualSummary || '').slice(0, 160),
            mapCandidateIds: Array.isArray(item?.mapCandidateIds)
              ? item.mapCandidateIds.slice(0, 8).filter(id => typeof id === 'string').map(id => id.slice(0, 120)) : []
          })),
          existingSteps: taskSteps.slice(-12).map(step => ({
            label: String(step?.label || '').slice(0, 160),
            status: String(step?.status || 'unknown').slice(0, 40)
          }))
        };
        const boundedSuggestionContextJson = JSON.stringify(boundedSuggestionContext);
        if (boundedSuggestionContextJson.length > 5000)
          throw new Error('تجاوز سياق اقتراح الخطوات الحد الآمن؛ لم يتم إنشاء اقتراح.');
        const prompt=[
          'أنت مخطط خطوات لمساعد Genshin Impact.',
          'استخدم الهدف وOCR ووصف الرؤية من الإطار الحالي لصياغة خطوات مقترحة فقط.',
          'OCR والرؤية قد يخطئان؛ افصل المشاهدات النصية والمرئية عن الاستنتاج، ولا تخترع أسماء أماكن أو متطلبات أو مكافآت.',
          'لا تعتبر ظهور نص أو أيقونة أو تغير المشهد دليلاً على إنجاز خطوة.',
          'استخدم ذاكرة الجلسة أدناه لتجنب إعادة اقتراح خطوات سبق اعتمادها أو التحقق منها. الذاكرة سياق تاريخي مساعد وليست دليلاً على الحالة الحالية.',
          'إذا كان السياق غير كافٍ أو كانت الشاشة في تحميل أو قائمة أو حوار، أعد خطوة واحدة تطلب توضيحاً أو انتظار الحالة المناسبة.',
          'لا تقترح ضغطات أو إحداثيات أو حركات تلقائية، ولا تدّع أن أي خطوة أُنجزت.',
          'أعد JSON فقط بالشكل: {"steps":["..."]}. الحد الأقصى 12 خطوة، وكل خطوة 160 حرفاً.',
          'الهدف: '+requestedGoal,
          'مصدر السياق: OCR من الإطار الحالي، timestamp='+capturedAtAfter+', sceneState='+sceneState,
          'النص المرئي المستخرج (غير مؤكد): '+visibleText,
          'استخدام الرؤية متعددة الوسائط: '+(visionUsed?'نعم':'لا؛ غير مفعلة في الإعدادات'),
          'وصف العناصر المرئية (غير مؤكد): '+(visualDescription||'غير متاح'),
          'سياق الجلسة السابق (لمنع التكرار فقط، وليس دليلاً حالياً): '+boundedSuggestionContextJson
        ].join('\n');
        const raw=await provider.generateText(prompt,{signal});
        if(!sameFrameIdentity(frameAfter,readFrameIdentity()))
          throw new Error('تغيرت صورة الشاشة أو جلسة التقاطها أثناء إنشاء الاقتراح؛ أُهملت النتيجة القديمة.');
        if(requestId!==taskSuggestionRequestId||requestedGoal!==currentGoal)
          return {available:false,reason:'تغير الهدف أثناء إنشاء الاقتراح؛ تم تجاهل النتيجة القديمة.'};
        const parsedSteps=parseTaskStepSuggestions(raw);
        const normalizeStep=value=>value.toLocaleLowerCase().normalize('NFKC')
          .replace(/[\p{P}\p{S}]+/gu,' ').replace(/\s+/g,' ').trim();
        const existingStepKeys=new Set(taskSteps.map(step=>normalizeStep(step.label)));
        const steps=parsedSteps.filter(step=>!existingStepKeys.has(normalizeStep(step)));
        suggestedTaskSteps=steps;
        addTaskEvidence({type:'task_steps_suggested',source:visionUsed?'ai_planner_with_current_frame_ocr_and_vision':'ai_planner_with_current_frame_ocr',
          capturedAtMs:capturedAtAfter,
          summary:'اقترح النموذج '+steps.length+' خطوات جديدة بعد مقارنة ذاكرة الجلسة؛ '+(parsedSteps.length-steps.length)+' اقتراحات مكررة حُذفت. المصدر OCR'+(visionUsed?' والرؤية متعددة الوسائط':' فقط')+'؛ الاقتراح ينتظر مراجعة المستخدم.'});
        return {available:true,approved:false,visionUsed,steps:[...steps]};
      }catch(error){
        if(requestId===taskSuggestionRequestId){
          suggestedTaskSteps=[];
          emitTaskProgress();
        }
        return {available:false,reason:error&&error.message?error.message:'تعذر إنشاء اقتراح موثوق.'};
      }
    };
    const approveSuggestedTaskSteps = ({userConfirmed=false}={}) => {
      if(userConfirmed!==true)return {available:false,reason:'يلزم موافقتك الصريحة قبل اعتماد الاقتراح.'};
      if(agent.getStatus().state!==agentCore.STATES.STOPPED)
        return {available:false,reason:'أوقف الوكيل قبل اعتماد الخطوات.'};
      if(!suggestedTaskSteps.length)return {available:false,reason:'لا توجد اقتراحات تنتظر الموافقة.'};
      const approved=[...suggestedTaskSteps];
      const result=setTaskSteps(approved);
      if(result.available){
        suggestedTaskSteps=[];
        addTaskEvidence({type:'task_steps_approved',source:'user_approved_ai_suggestion',
          summary:'وافق المستخدم على '+approved.length+' خطوات مقترحة من النموذج.'});
      }
      return result;
    };
    const setTaskSteps = steps => {
      if(agent.getStatus().state!==agentCore.STATES.STOPPED)
        return {available:false,reason:'أوقف الوكيل قبل تعديل خطوات المهمة.'};
      if(!Array.isArray(steps)||steps.length<1||steps.length>12||
         steps.some(step=>typeof step!=='string'||!step.trim()||step.trim().length>160))
        return {available:false,reason:'أدخل من خطوة واحدة إلى 12 خطوة، وكل خطوة نص واضح لا يتجاوز 160 حرفاً.'};
      taskSuggestionRequestId++;
      suggestedTaskSteps=[];
      taskSteps=steps.map((label,index)=>({
        id:'step-'+(index+1),label:label.trim(),status:'pending',
        confirmationSource:null,verifiedAtMs:null
      }));
      taskCompletionVerified=false;
      addTaskEvidence({type:'task_steps_defined',source:'user_supplied_step_list',
        summary:'تم إعداد '+taskSteps.length+' خطوات فرعية للهدف.'});
      return {available:true,total:taskSteps.length};
    };
    const confirmTaskStep = (stepId,{userConfirmed=false}={}) => {
      if(userConfirmed!==true)return {available:false,reason:'يلزم تأكيد المستخدم للخطوة.'};
      const step=taskSteps.find(item=>item.id===stepId);
      if(!step)return {available:false,reason:'الخطوة غير موجودة.'};
      const firstUnverified=taskSteps.find(item=>item.status!=='verified');
      if(firstUnverified!==step)return {available:false,reason:'يجب التعامل مع الخطوات بالترتيب.'};
      if(step.status!=='pending')return {available:false,reason:'الخطوة ليست بانتظار التأكيد.'};
      step.status='user_confirmed';
      step.confirmationSource='user';
      addTaskEvidence({type:'task_step_user_confirmed',source:'user_confirmation',
        summary:'أكد المستخدم الخطوة: '+step.label});
      return {available:true,step:{...step}};
    };
    const verifyTaskStep = async (stepId,{userConfirmed=false}={}) => {
      if(userConfirmed!==true)return {available:false,reason:'يلزم طلب المستخدم للتحقق من الخطوة.'};
      const step=taskSteps.find(item=>item.id===stepId);
      if(!step||step.status!=='user_confirmed')
        return {available:false,reason:'أكد الخطوة أولاً قبل طلب التحقق المستقل.'};
      if(typeof provider.verifyTaskStepCompletion!=='function')
        return {available:false,reason:'موفر اللعب لا يوفر مدققاً مستقلاً للخطوات بعد.'};
      const index=taskSteps.indexOf(step);
      if(taskSteps.slice(0,index).some(item=>item.status!=='verified'))
        return {available:false,reason:'لم يتم التحقق من الخطوات السابقة بعد.'};
      let verified=false;
      try{
        verified=await provider.verifyTaskStepCompletion({
          goal:currentGoal,step:{id:step.id,label:step.label},
          currentStepIndex:index,perception:provider.getLatestPerception?.()||null
        })===true;
      }catch(_){verified=false;}
      if(!verified)return {available:false,reason:'لم يقدم المدقق دليلاً مستقلاً كافياً؛ بقيت الخطوة غير موثقة.'};
      step.status='verified';
      step.verifiedAtMs=Number(provider.getLatestFrameCapturedAtMs?.())||null;
      addTaskEvidence({type:'task_step_verified',source:'independent_step_verifier',
        capturedAtMs:step.verifiedAtMs,summary:'تم التحقق مستقلاً من الخطوة: '+step.label});
      return {available:true,step:{...step}};
    };
    const getSessionMemory = () => ({
      goal: currentGoal,
      visitedMapCandidateIds: Array.from(visitedMapCandidateIds),
      visitedMapCandidateCount: visitedMapCandidateIds.size,
      recentContext:recentSessionContext.slice(-6).map(item=>({...item}))
    });
    const getCurrentMapIdentity = () => {
      const calibration=getCalibration();
      const identity=calibration&&calibration.mapIdentity;
      if(!identity||typeof identity!=='object')return null;
      const rawMapId=typeof identity.mapId==='string'?identity.mapId.trim():identity.mapId;
      const numericStringMapId=typeof rawMapId==='string'&&/^\d+$/.test(rawMapId)&&
        Number.isSafeInteger(Number(rawMapId))?Number(rawMapId):null;
      const mapId=Number.isInteger(rawMapId)&&rawMapId>=0
        ?rawMapId
        :numericStringMapId!==null?numericStringMapId
          :typeof rawMapId==='string'&&rawMapId?rawMapId:null;
      return {
        mapId,
        region:typeof identity.region==='string'?identity.region.trim():'',
        floor:typeof identity.floor==='string'?identity.floor.trim():''
      };
    };
    const exportSessionCheckpoint = () => JSON.stringify({
      schema:'game-mind-genshin-session-checkpoint',
      version:1,
      goal:currentGoal,
      mapIdentity:getCurrentMapIdentity(),
      visitedMapCandidateIds:Array.from(visitedMapCandidateIds),
      evidence:taskEvidence.slice(-50),
      steps:taskSteps.map(step=>({...step}))
    });
    const restoreSessionCheckpoint = raw => {
      if(agent.getStatus().state!==agentCore.STATES.STOPPED)
        return {available:false,reason:'أوقف الوكيل قبل استعادة نقطة الجلسة.'};
      let checkpoint;
      try{
        checkpoint=typeof raw==='string'?JSON.parse(raw):raw;
      }catch(_){return {available:false,reason:'ملف نقطة الاستعادة ليس JSON صالحاً.'};}
      if(!checkpoint||checkpoint.schema!=='game-mind-genshin-session-checkpoint'||checkpoint.version!==1||
         typeof checkpoint.goal!=='string'||!Array.isArray(checkpoint.visitedMapCandidateIds)||
         !Array.isArray(checkpoint.evidence)||!Array.isArray(checkpoint.steps||[]))
        return {available:false,reason:'صيغة نقطة الاستعادة غير مدعومة أو ناقصة.'};
      if(checkpoint.goal.trim()!==currentGoal)
        return {available:false,reason:'هدف الجلسة الحالي لا يطابق الهدف المحفوظ.'};
      const currentIdentity=getCurrentMapIdentity();
      if(JSON.stringify(checkpoint.mapIdentity||null)!==JSON.stringify(currentIdentity))
        return {available:false,reason:'هوية الخريطة الحالية تختلف عن نقطة الاستعادة؛ لم تُستعد المواقع.'};
      taskSuggestionRequestId++;
      suggestedTaskSteps=[];
      const ids=checkpoint.visitedMapCandidateIds.filter(id=>
        typeof id==='string'&&id.trim()&&id.length<=120).slice(0,200);
      visitedMapCandidateIds.clear();
      ids.forEach(id=>visitedMapCandidateIds.add(id));
      latestMapCandidateIds=new Set();
      taskEvidence.length=0;
      recentSessionContext.length=0;
      lastTaskProgressText='';
      lastTaskProgressSignal={status:'unknown',verified:false,reason:'استعادة الجلسة لا تستعيد حالة المشهد الحالية.'};
      checkpoint.evidence.slice(-50).forEach(item=>{
        if(!item||typeof item.type!=='string')return;
        taskEvidence.push({
          type:item.type,
          source:'restored_historical_record',
          capturedAtMs:null,
          historical:true,
          summary:typeof item.summary==='string'?item.summary.slice(0,240):'دليل تاريخي مستعاد'
        });
      });
      taskSteps=(checkpoint.steps||[]).filter(step=>step&&typeof step.id==='string'&&
        typeof step.label==='string'&&['pending','user_confirmed','verified'].includes(step.status))
        .slice(0,12).map(step=>({
          id:step.id.slice(0,40),label:step.label.slice(0,160),
          status:'pending',confirmationSource:null,verifiedAtMs:null,
          historicalStatus:step.status
        }));
      taskCompletionVerified=false;
      emitTaskProgress();
      return {available:true,restoredVisitedCount:visitedMapCandidateIds.size,
        historicalEvidenceCount:taskEvidence.length,completionVerified:false};
    };
    const confirmMapCandidateVisited = (markerId,{userConfirmed=false}={}) => {
      if(userConfirmed!==true)return {available:false,reason:'يلزم تأكيد المستخدم قبل تسجيل زيارة الموقع.'};
      if(typeof markerId!=='string'||!markerId.trim()||markerId.length>120)
        return {available:false,reason:'معرّف علامة الخريطة غير صالح.'};
      const id=markerId.trim();
      if(!latestMapCandidateIds.has(id))
        return {available:false,reason:'العلامة ليست ضمن نتائج الملاحظة الأخيرة؛ لن تُسجل كزيارة.'};
      if(visitedMapCandidateIds.size>=200&&!visitedMapCandidateIds.has(id))
        return {available:false,reason:'وصلت ذاكرة المواقع لهذه الجلسة إلى حدها الأقصى.'};
      visitedMapCandidateIds.add(id);
      addTaskEvidence({type:'confirmed_visit',source:'user_confirmation',summary:'أكد المستخدم زيارة علامة خريطة: '+id});
      return {available:true,markerId:id,visitedMapCandidateCount:visitedMapCandidateIds.size};
    };

    const observe = async ({ signal } = {}) => {
      // OCR and optional multimodal vision must describe one unchanged frame.
      // Native bridge calls capture the latest frame independently, so check
      // after each asynchronous stage and retry the whole observation once.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const frameIdentityBefore=readFrameIdentity();
        if(!frameIdentityBefore){
          throw new Error('لا توجد صورة شاشة حديثة ذات توقيت وجلسة التقاط موثوقين؛ ابدأ مراقبة الشاشة أولاً');
        }
        // Bind this observation to the exact calibration active when perception begins.
        const calibrationSnapshot = JSON.stringify(getCalibration());
        const ocr = await provider.recognizeLatestFrame({ signal });
        const frameIdentityAfterOcr=readFrameIdentity();
        if(!frameIdentityAfterOcr)throw new Error('اختفت صورة الشاشة أو جلسة التقاطها أثناء تحليل OCR؛ أعد المحاولة');
        if(!sameFrameIdentity(frameIdentityBefore,frameIdentityAfterOcr))continue;
        const frameAfterOcr=frameIdentityAfterOcr.dataUrl;
        const capturedAtAfterOcr=frameIdentityAfterOcr.capturedAtMs;

        let vision = '';
        let visionReady = false;
        const visionEnabled = typeof useVision === 'function' ? useVision() === true : useVision === true;
        if (visionEnabled) {
          if (typeof provider.isVisionReady !== 'function' || provider.isVisionReady() !== true) {
            throw new Error('الرؤية غير جاهزة: حمّل نموذج الرؤية mmproj المتوافق أولاً');
          }
          visionReady = true;
          if (typeof provider.analyzeLatestFrame !== 'function') {
            throw new Error('تحليل الرؤية متعدد الوسائط غير متاح في الموفر');
          }
          vision = await provider.analyzeLatestFrame(
            'حلّل إطار Genshin Impact وأعد JSON صالحاً فقط وفق المخطط: {\"schemaVersion\":1,\"sceneSummary\":\"وصف موجز للمشهد\",\"movementMode\":\"grounded|walking|running|sprinting|climbing|jumping|falling|landing|airborne|swimming|gliding|unknown\",\"climbableSurface\":\"yes|no|uncertain\",\"surfaceContact\":\"contact|not_contact|uncertain\",\"staminaStatus\":\"high|medium|low|critical|not_visible|uncertain\",\"staminaFraction\":null,\"ledgeState\":\"approaching_edge|at_ledge|ledge_cleared|no_ledge|uncertain\",\"evidence\":\"دليل بصري موجز\",\"characterFacing\":{\"status\":\"visible|not_visible|uncertain\",\"screenDirection\":\"up|up_right|right|down_right|down|down_left|left|up_left|unclear\",\"confidence\":0.0,\"evidence\":\"دليل من اتجاه الجذع/الوجه الظاهر فقط\"},\"enemyTargets\":[{\"left\":0.2,\"top\":0.2,\"right\":0.4,\"bottom\":0.6,\"confidence\":0.7,\"evidence\":\"دليل قصير على ظهور جسم الخصم\"}]}. enemyTargets لا تتجاوز أربعة صناديق نسبية 0..1 حول أجسام خصوم ظاهرة بوضوح؛ لا تدرج أشرطة الصحة أو مؤشرات التصويب أو الشخصية أو عناصر الواجهة. إذا لم يظهر خصم واضح فاستخدم مصفوفة فارغة. لا تخمّن صناديق أو مواقع. لا تصف الشخصية بأنها تتسلق إلا إذا ظهرت وضعية التسلق بوضوح. لا تعتبر مجرد قرب الجدار ملامسة مؤكدة. حدّد ledgeState فقط إذا ظهرت حافة/قمة المنصة أو تجاوزها بوضوح في الإطار؛ لا تستنتج الوصول إلى القمة من مجرد تغير زاوية الكاميرا أو اختفاء الجدار. قدّر نسبة التحمل فقط إذا كان الشريط ظاهراً بوضوح، وإلا استخدم null وnot_visible أو uncertain. إذا كانت شخصية اللاعب ظاهرة بوضوح، قدّر اتجاه مواجهتها داخل صورة الشاشة فقط من هيئة الجسم/الوجه/الجذع؛ لا تستنتج الاتجاه العالمي أو اتجاه الخريطة من الكاميرا أو المؤشر أو الحركة. إذا كانت الشخصية من الخلف أو محجوبة أو صغيرة أو ملتبسة، اجعل status=uncertain أو not_visible وscreenDirection=unclear وconfidence=0 مع سبب موجز. هذا مرشح بصري غير موثوق ولا يثبت هوية اللاعب ولا يسمح بالحركة. لا تقترح أي إجراء أو ضغط.',
            { signal }
          );
          if (typeof vision !== 'string' || !vision.trim() || vision.length > 20000) {
            throw new Error('نتيجة تحليل الرؤية غير صالحة');
          }
          if (provider.isVisionReady() !== true) {
            throw new Error('فُقدت جاهزية نموذج الرؤية أثناء التحليل؛ أوقف الوكيل وأعد تحميل mmproj');
          }
          const frameIdentityAfterVision=readFrameIdentity();
          if(!frameIdentityAfterVision)throw new Error('اختفت صورة الشاشة أو جلسة التقاطها أثناء تحليل الرؤية؛ أعد المحاولة');
          if(!sameFrameIdentity(frameIdentityAfterOcr,frameIdentityAfterVision))continue;
        }
        if (JSON.stringify(getCalibration()) !== calibrationSnapshot) {
          throw new Error('تغيرت معايرة الشاشة أثناء الملاحظة؛ أعد قراءة المشهد قبل التخطيط');
        }
        // Capture the combat OCR sequence before binding the observation frame.
        // The planner and dispatcher must refer to the exact same final frame.
        const combatControlSequence=await captureCombatControlSequence(provider,getCalibration());
        const finalFrameIdentity=readFrameIdentity();
        if(!finalFrameIdentity)continue;
        const sequenceBoundToLatest=typeof combatControlSequence.frameDataUrl==='string'&&
          sameFrameIdentity({
            dataUrl:combatControlSequence.frameDataUrl,
            capturedAtMs:combatControlSequence.frameCapturedAtMs,
            captureGeneration:combatControlSequence.captureGeneration
          },finalFrameIdentity);
        if(sequenceBoundToLatest){
          // Use the final OCR frame from the sequence so planning, perception,
          // and dispatch all share one capture identity.
        }else if(sameFrameIdentity(frameIdentityAfterOcr,finalFrameIdentity)){
          // A missing sequence is non-fatal for ordinary observation; combat
          // actions remain blocked by the unavailable sequence gate.
        }else continue;
        const finalOcrLines=sequenceBoundToLatest&&Array.isArray(combatControlSequence.lines)
          ?combatControlSequence.lines:ocr.lines;
        const finalOcrText=finalOcrLines.map(line=>typeof line?.text==='string'?line.text:'').filter(Boolean).join('\n');
        const finalOcr={...ocr,lines:finalOcrLines,text:sequenceBoundToLatest?finalOcrText:ocr.text};
        const boundFrameIdentity=sequenceBoundToLatest?finalFrameIdentity:frameIdentityAfterOcr;
        const frameChangedForSequence=boundFrameIdentity.dataUrl!==frameAfterOcr||
          boundFrameIdentity.capturedAtMs!==capturedAtAfterOcr;
        const currentProgressText = (sequenceBoundToLatest?finalOcrText:(typeof ocr.text==='string'?ocr.text:finalOcrText)).trim();
        lastTaskProgressSignal = {
          ...classifyTaskProgressChange(currentGoal,lastTaskProgressText,currentProgressText),
          capturedAtMs:boundFrameIdentity.capturedAtMs
        };
        lastTaskProgressText = currentProgressText;
        lastObservedOcrText = currentProgressText;
        return { frame: boundFrameIdentity.dataUrl, frameCapturedAtMs: boundFrameIdentity.capturedAtMs,
          captureGeneration:boundFrameIdentity.captureGeneration, observedAtWallClockMs: Date.now(),
          ocr:finalOcr, vision:frameChangedForSequence?'':vision,
          visionReady:frameChangedForSequence?false:visionReady, calibrationSnapshot,
          combatControlSequence, taskProgressSignal:{...lastTaskProgressSignal} };
      }
      throw new Error('تغيرت الشاشة أثناء تحليل OCR أو الرؤية؛ أعد المحاولة للحصول على قراءة متطابقة');
    };
    const perceive = async observation => {
      const lines = observation.ocr.lines
        .filter(line => line && typeof line.text === 'string' && line.normalizedBox)
        .map(line => ({
          text: line.text,
          box: {
            left: line.normalizedBox.left,
            top: line.normalizedBox.top,
            right: line.normalizedBox.right,
            bottom: line.normalizedBox.bottom
          }
        }));
      let mapCandidates=[];
      const activeTaskStep=taskSteps.find(step=>step.status!=='verified')||null;
      const mapSearchGoal=activeTaskStep?activeTaskStep.label:currentGoal;
      if(typeof provider.getObjectiveMapCandidates==='function'){
        try{
          const found=await provider.getObjectiveMapCandidates({
            goal:mapSearchGoal,
            parentGoal:currentGoal,
            stepId:activeTaskStep?activeTaskStep.id:null,
            stepLabel:activeTaskStep?activeTaskStep.label:null,
            mapIdentity:getCurrentMapIdentity(),
            frameCapturedAtMs:observation.frameCapturedAtMs,
            captureGeneration:observation.captureGeneration,
            visibleText:observation.ocr.text||''
          });
          const latestFrameIdentity=readFrameIdentity();
          const expectedFrameIdentity={dataUrl:observation.frame,capturedAtMs:observation.frameCapturedAtMs,
            captureGeneration:observation.captureGeneration};
          const calibrationStillCurrent=typeof observation.calibrationSnapshot==='string'&&
            JSON.stringify(getCalibration())===observation.calibrationSnapshot;
          if(!sameFrameIdentity(expectedFrameIdentity,latestFrameIdentity)||!calibrationStillCurrent)
            mapCandidates=[];
          else if(Array.isArray(found))mapCandidates=found.slice(0,10);
        }catch(_){mapCandidates=[];}
      }
      mapCandidates=mapCandidates.filter(candidate=>candidate&&candidate.marker&&
        typeof candidate.marker.id==='string'&&candidate.marker.id.trim()&&candidate.marker.id.length<=120)
        .map(candidate=>{
          const stepMatch=!!(activeTaskStep&&candidate.evidence&&candidate.evidence.goalTitleMatch===true);
          return {...candidate,
            taskStepId:stepMatch?activeTaskStep.id:null,
            taskStepLabel:stepMatch?activeTaskStep.label:null,
            taskStepMatch:stepMatch,
            requiresWorldPositionConfirmation:true,
            autoNavigationAllowed:false
          };
        });
      latestMapCandidateIds=new Set(mapCandidates.map(candidate=>candidate.marker.id));
      const suggestedIds=Array.from(latestMapCandidateIds);
      mapCandidates=mapCandidates.filter(candidate=>!visitedMapCandidateIds.has(candidate.marker.id));
      const contextEntry={
        capturedAtMs:observation.frameCapturedAtMs,
        sceneState:classifyOcrSceneState('',observation.ocr.text||''),
        textSummary:(observation.ocr.text||'').trim().slice(0,240),
        visualSummary:(observation.vision||'').trim().slice(0,240),
        mapCandidateIds:suggestedIds.slice(0,10),
        mapCandidateAssociations:mapCandidates.filter(candidate=>candidate.taskStepMatch).map(candidate=>({
          markerId:candidate.marker.id,stepId:candidate.taskStepId,stepLabel:candidate.taskStepLabel
        })).slice(0,10),
        progressSignal:observation.taskProgressSignal?{...observation.taskProgressSignal}:null
      };
      recentSessionContext.push(contextEntry);
      if(recentSessionContext.length>12)recentSessionContext.shift();
      if(observation.taskProgressSignal&&
         ['objective_text_signal_unverified','text_changed_unconfirmed'].includes(observation.taskProgressSignal.status)){
        addTaskEvidence({
          type:observation.taskProgressSignal.status,
          source:'ocr_comparison_unverified',
          capturedAtMs:observation.frameCapturedAtMs,
          summary:observation.taskProgressSignal.reason
        });
      }
      addTaskEvidence({
        type:'observation',source:'current_frame_ocr',
        capturedAtMs:observation.frameCapturedAtMs,
        summary:contextEntry.textSummary
      });
      if(suggestedIds.length)addTaskEvidence({
        type:'map_candidates',source:'catalog_search_only',
        capturedAtMs:observation.frameCapturedAtMs,
        summary:'مرشحات خريطة؛ ترتيبها وصفي ولا يثبت الموقع أو الزيارة أو إكمال الهدف.',
        markerIds:suggestedIds,
        candidateRankings:mapCandidates.map(candidate=>({
          markerId:candidate.marker.id,
          score:candidate.ranking?.score??0,
          status:candidate.ranking?.status||'unranked',
          reasons:candidate.ranking?.reasons||[]
        }))
      });
      const matchedStepCandidates=mapCandidates.filter(candidate=>candidate.taskStepMatch);
      if(activeTaskStep)addTaskEvidence({
        type:'step_map_candidates',source:'catalog_step_title_match',
        capturedAtMs:observation.frameCapturedAtMs,
        summary:matchedStepCandidates.length
          ?'مرشحات تطابق عنوان الخطوة الفرعية نصياً؛ لا تثبت وجود الموقع أو زيارته.'
          :'لم تظهر مرشحات تطابق عنوان الخطوة الفرعية في هذه الملاحظة.',
        markerIds:matchedStepCandidates.map(candidate=>candidate.marker.id),
        candidateRankings:matchedStepCandidates.map(candidate=>({
          markerId:candidate.marker.id,
          score:candidate.ranking?.score??0,
          status:candidate.ranking?.status||'unranked',
          reasons:candidate.ranking?.reasons||[]
        })),
        stepId:activeTaskStep.id,stepLabel:activeTaskStep.label
      });
      let healthBarAnalysis={status:'not_calibrated',bars:[],verified:false};
      const activeCalibration=getCalibration();
      if(activeCalibration&&Array.isArray(activeCalibration.healthBars)&&
         activeCalibration.healthBars.length&&typeof provider.getLatestFrameImageData==='function'){
        try{
          const imageData=await provider.getLatestFrameImageData({
            expectedFrameCapturedAtMs:observation.frameCapturedAtMs,
            expectedFrameDataUrl:observation.frame,
            expectedCaptureGeneration:observation.captureGeneration
          });
          const currentFrameIdentity=readFrameIdentity();
          const expectedFrameIdentity={dataUrl:observation.frame,capturedAtMs:observation.frameCapturedAtMs,
            captureGeneration:observation.captureGeneration};
          const frameStillCurrent=sameFrameIdentity(expectedFrameIdentity,currentFrameIdentity)&&
            JSON.stringify(getCalibration())===observation.calibrationSnapshot;
          if(imageData&&frameStillCurrent){
            healthBarAnalysis=analyzeCalibratedHealthBars(imageData,activeCalibration.healthBars);
          }else healthBarAnalysis={status:'stale_frame_or_calibration',bars:[],verified:false};
        }catch(_){healthBarAnalysis={status:'image_decode_unavailable',bars:[],verified:false};}
      }
      let positionAssessment={status:'unavailable',verified:false,canGuideMovement:false,confidence:null,
        reason:'لا يوجد إسقاط حديث متطابق مع إطار الملاحظة.'};
      let orientationAssessment={status:'unavailable',available:false,shapeDirectionCandidateAvailable:false,
        facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,
        canGuideMovement:false,reason:'لا توجد أدلة اتجاه متعددة الإطارات مرتبطة بالملاحظة الحالية.'};
      let headingAssessment={status:'unavailable',verified:false,canGuideMovement:false,
        facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,
        frameCapturedAtMs:observation.frameCapturedAtMs,
        reason:'لا يوجد مرجع عالمي مستقل يثبت اتجاه مواجهة الشخصية.'};
      let markerCorroboration={available:false,corroborated:false,playerIdentityVerified:false,
        canGuideMovement:false,frameCapturedAtMs:observation.frameCapturedAtMs,
        reason:'لا توجد مطابقة متقاطعة من الكاشفين مرتبطة بإطار الملاحظة الحالي.'};
      let playerIdentityAttestation=null;
      if(typeof provider.getMinimapPositionProjection==='function'){
        try{
          const projected=await provider.getMinimapPositionProjection({
            frameCapturedAtMs:observation.frameCapturedAtMs,
            captureGeneration:observation.captureGeneration,
            mapIdentity:getCurrentMapIdentity()
          });
          const expectedFrameIdentity={dataUrl:observation.frame,capturedAtMs:observation.frameCapturedAtMs,
            captureGeneration:observation.captureGeneration};
          const frameStillCurrent=sameFrameIdentity(expectedFrameIdentity,readFrameIdentity())&&
            JSON.stringify(getCalibration())===observation.calibrationSnapshot;
          const identity=getCurrentMapIdentity();
          const normalizeMapId=value=>{
            const raw=typeof value==='string'?value.trim():value;
            return typeof raw==='string'&&/^\\d+$/.test(raw)&&Number.isSafeInteger(Number(raw))
              ?String(Number(raw)):String(raw??'');
          };
          // Preserve camera-sector diagnostics even when world-position projection is unavailable.
          if(projected&&frameStillCurrent&&
            projected.captureGenerationAvailable===true&&
            Number.isSafeInteger(projected.captureGeneration)&&projected.captureGeneration>=0&&
            projected.captureGeneration===observation.captureGeneration&&
            projected.capturedAtMs===observation.frameCapturedAtMs&&
            normalizeMapId(projected.mapId)===normalizeMapId(identity?.mapId)&&
            projected.region===identity?.region&&projected.floor===identity?.floor){
          const nativeCamera=projected.cameraOrientation;
          if(nativeCamera&&nativeCamera.frameCapturedAtMs===observation.frameCapturedAtMs&&
            nativeCamera.captureGenerationAvailable===true&&
            Number.isSafeInteger(nativeCamera.captureGeneration)&&nativeCamera.captureGeneration>=0&&
            nativeCamera.captureGeneration===observation.captureGeneration&&
            normalizeMapId(nativeCamera.mapIdentity?.mapId)===normalizeMapId(identity?.mapId)&&
            nativeCamera.mapIdentity?.region===identity?.region&&
            nativeCamera.mapIdentity?.floor===identity?.floor){
            orientationAssessment={
              ...orientationAssessment,
              nativeCameraRotationCandidate:{
                available:nativeCamera.available===true,
                angleDegrees:Number.isFinite(nativeCamera.angleDegrees)?nativeCamera.angleDegrees:null,
                peakScore:Number.isFinite(nativeCamera.peakScore)?Math.max(0,Math.min(1000000,nativeCamera.peakScore)):0,
                temporalAvailable:nativeCamera.temporalAvailable===true&&nativeCamera.temporalFrameCount===3&&
                  Number.isSafeInteger(nativeCamera.temporalFirstFrameCapturedAtMs)&&
                  Number.isSafeInteger(nativeCamera.temporalLastFrameCapturedAtMs)&&
                  nativeCamera.temporalFirstFrameCapturedAtMs>0&&
                  nativeCamera.temporalFirstFrameCapturedAtMs<nativeCamera.temporalLastFrameCapturedAtMs&&
                  nativeCamera.temporalLastFrameCapturedAtMs===observation.frameCapturedAtMs&&
                  nativeCamera.temporalLastFrameCapturedAtMs-nativeCamera.temporalFirstFrameCapturedAtMs<=750&&
                  Number.isFinite(nativeCamera.temporalNetRotationDegrees),
                temporalFrameCount:Number.isSafeInteger(nativeCamera.temporalFrameCount)
                  ?Math.max(0,Math.min(3,nativeCamera.temporalFrameCount)):0,
                temporalNetRotationDegrees:Number.isFinite(nativeCamera.temporalNetRotationDegrees)
                  ?Math.max(-180,Math.min(180,nativeCamera.temporalNetRotationDegrees)):null,
                temporalMedianPeakScore:Number.isFinite(nativeCamera.temporalMedianPeakScore)
                  ?Math.max(0,Math.min(1000000,nativeCamera.temporalMedianPeakScore)):0,
                temporalReason:typeof nativeCamera.temporalReason==='string'
                  ?nativeCamera.temporalReason.slice(0,120):'temporal_sequence_unavailable',
                reason:typeof nativeCamera.reason==='string'?nativeCamera.reason.slice(0,120):'',
                verified:false,cameraRotationVerified:false,facingDirectionAvailable:false,
                playerIdentityVerified:false,canGuideMovement:false
              },
              nativeCameraRotationFrameCapturedAtMs:nativeCamera.frameCapturedAtMs
            };
          }
          }
          if(projected&&frameStillCurrent&&
            projected.captureGenerationAvailable===true&&
            Number.isSafeInteger(projected.captureGeneration)&&projected.captureGeneration>=0&&
            projected.captureGeneration===observation.captureGeneration&&
            projected.capturedAtMs===observation.frameCapturedAtMs&&
            normalizeMapId(projected.mapId)===normalizeMapId(identity?.mapId)&&
            projected.region===identity?.region&&projected.floor===identity?.floor){
            if(projected.available===true&&Number.isFinite(projected.x)&&Number.isFinite(projected.y)){
              positionAssessment={status:'world_projection_unverified',verified:false,canGuideMovement:false,
                confidence:null,x:projected.x,y:projected.y,frameCapturedAtMs:projected.capturedAtMs,
                mapId:projected.mapId,region:projected.region,floor:projected.floor,
                source:projected.source||'manual_minimap_projection',
                reason:'إسقاط هندسي من مؤشر اختاره المستخدم؛ لم تثبت هوية اللاعب أو اتجاهه، ولا يسمح بالحركة.'};
            }
            const attestation=projected.playerIdentityAttestation;
            if(attestation&&attestation.status==='user_attested_candidate'&&
              attestation.frameCapturedAtMs===observation.frameCapturedAtMs&&
              attestation.captureGenerationAvailable===true&&
              Number.isSafeInteger(attestation.captureGeneration)&&attestation.captureGeneration>=0&&
              attestation.captureGeneration===observation.captureGeneration&&
              attestation.mapIdentity?.mapId===projected.mapId&&
              attestation.mapIdentity?.region===projected.region&&
              attestation.mapIdentity?.floor===projected.floor){
              playerIdentityAttestation={status:'user_attested_candidate',
                confirmedBy:attestation.confirmedBy,evidence:attestation.evidence,
                frameCapturedAtMs:attestation.frameCapturedAtMs,
                captureGenerationAvailable:true,captureGeneration:attestation.captureGeneration,
                mapIdentity:{mapId:projected.mapId,region:projected.region,floor:projected.floor},
                automatedVerification:false,playerIdentityVerified:false,canGuideMovement:false};
            }
            const corroboration=projected.markerCorroboration;
            if(corroboration&&corroboration.frameCapturedAtMs===observation.frameCapturedAtMs&&
              corroboration.captureGenerationAvailable===true&&
              Number.isSafeInteger(corroboration.captureGeneration)&&corroboration.captureGeneration>=0&&
              corroboration.captureGeneration===observation.captureGeneration){
              markerCorroboration={
                available:corroboration.available===true,
                corroborated:corroboration.corroborated===true,
                selectedMarkerMatch:corroboration.selectedMarkerMatch===true,
                playerIdentityVerified:false,
                canGuideMovement:false,
                frameCapturedAtMs:corroboration.frameCapturedAtMs,
                reason:typeof corroboration.reason==='string'?corroboration.reason:
                  'مطابقة الكاشفين تشخيصية فقط ولا تثبت هوية اللاعب.'
              };
            }
            const orientation=projected.orientationDiagnostics;
            if(orientation&&orientation.frameCapturedAtMs===observation.frameCapturedAtMs&&
              orientation.captureGenerationAvailable===true&&
              Number.isSafeInteger(orientation.captureGeneration)&&orientation.captureGeneration>=0&&
              orientation.captureGeneration===observation.captureGeneration&&
              orientation.frameCount>=3){
              const shape=orientation.brightOrientationSequence||{};
              const axisCamera=orientation.markerAxisRotationRelation||{};
              const shapeMotion=orientation.markerShapeMotionRelation||{};
              const rotation=orientation.backgroundRotationSummary||{};
              orientationAssessment={
                ...orientationAssessment,
                status:'shape_axis_diagnostic_only',
                available:shape.available===true&&axisCamera.available===true,
                frameCapturedAtMs:orientation.frameCapturedAtMs,
                frameCount:orientation.frameCount,
                shapeAxisStable:shape.stable===true,
                shapeAxisDegrees:Number.isFinite(shape.axisMeanDegrees)?shape.axisMeanDegrees:null,
                shapeAxisPolarity:['positive_axis','negative_axis'].includes(shape.dominantPolarity)
                  ?shape.dominantPolarity:'indeterminate',
                backgroundRelation:['co_rotates_with_background','screen_axis_stable_during_background_rotation',
                  'mixed_or_low_rotation','divergent'].includes(axisCamera.relation)?axisCamera.relation:'indeterminate',
                relativeMotionRelation:['aligned','opposed','transverse','oblique'].includes(shapeMotion.relation)
                  ?shapeMotion.relation:'indeterminate',
                backgroundRotationMedianDegrees:Number.isFinite(rotation.medianDegrees)?rotation.medianDegrees:null,
                backgroundRotationDirectionConsistent:rotation.directionConsistent===true,
                facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,
                canGuideMovement:false,
                reason:'محور الشكل ومقارنته بدوران الخلفية والحركة النسبية تشخيصات بصرية فقط؛ لا تثبت مقدمة اللاعب أو اتجاه مواجهته.'
              };
            }
            const candidate=projected.worldHeadingCandidate;
            if(candidate&&candidate.available===true&&
              candidate.frameCapturedAtMs===observation.frameCapturedAtMs&&
              candidate.captureGenerationAvailable===true&&
              Number.isSafeInteger(candidate.captureGeneration)&&candidate.captureGeneration>=0&&
              candidate.captureGeneration===observation.captureGeneration&&
              normalizeMapId(candidate.mapId)===normalizeMapId(identity?.mapId)&&
              candidate.region===identity?.region&&candidate.floor===identity?.floor){
              headingAssessment={
                status:'world_heading_candidate_unverified',
                verified:false,worldHeadingCandidateAvailable:candidate.worldHeadingCandidateAvailable===true,
                worldHeadingCandidateDegrees:Number.isFinite(candidate.worldHeadingCandidateDegrees)
                  ?candidate.worldHeadingCandidateDegrees:null,
                worldDirectionVector:candidate.worldDirectionVector&&
                  Number.isFinite(candidate.worldDirectionVector.x)&&Number.isFinite(candidate.worldDirectionVector.y)
                  ?{x:candidate.worldDirectionVector.x,y:candidate.worldDirectionVector.y}:null,
                facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,
                canGuideMovement:false,frameCapturedAtMs:candidate.frameCapturedAtMs,
                mapId:candidate.mapId,region:candidate.region,floor:candidate.floor,
                reason:candidate.reason||'اتجاه مرشح هندسي فقط؛ يحتاج تأكيداً مستقلاً لهوية اللاعب ومقدمة الشخصية واتجاه الكاميرا.'
              };
            }
          }else if(projected&&typeof projected.reason==='string'){
            positionAssessment={...positionAssessment,reason:projected.reason};
          }
        }catch(_){}
      }
      const traversalAssessment = parseTraversalVisionAssessment(observation.vision, observation.frameCapturedAtMs, observation.captureGeneration);
      const combatVisionAssessment = parseCombatVisionAssessment(observation.vision, observation.frameCapturedAtMs, observation.captureGeneration);
      if(combatVisionAssessment.status==='enemy_body_regions_visual_candidates'){
        const previous=enemyTargetHistory[enemyTargetHistory.length-1];
        if(!previous||previous.captureGeneration!==combatVisionAssessment.captureGeneration||
          combatVisionAssessment.frameCapturedAtMs<=previous.frameCapturedAtMs||
          combatVisionAssessment.frameCapturedAtMs-previous.frameCapturedAtMs>1000)enemyTargetHistory=[];
        if(!enemyTargetHistory.some(frame=>frame.frameCapturedAtMs===combatVisionAssessment.frameCapturedAtMs)){
          enemyTargetHistory.push(combatVisionAssessment);
          if(enemyTargetHistory.length>3)enemyTargetHistory.shift();
        }
      }else enemyTargetHistory=[];
      const enemyTargetSequence=summarizeEnemyTargetSequence(enemyTargetHistory);
      if (traversalAssessment.status === 'visual_traversal_candidate_unverified') {
        const previous = traversalHistory[traversalHistory.length - 1];
        if (!previous || previous.captureGeneration !== traversalAssessment.captureGeneration ||
            traversalAssessment.frameCapturedAtMs <= previous.frameCapturedAtMs ||
            traversalAssessment.frameCapturedAtMs - previous.frameCapturedAtMs > 1500) {
          traversalHistory = [];
        }
        if (!traversalHistory.some(frame => frame.frameCapturedAtMs === traversalAssessment.frameCapturedAtMs)) {
          traversalHistory.push(traversalAssessment);
          if (traversalHistory.length > 3) traversalHistory.shift();
        }
      } else {
        traversalHistory = [];
      }
      const traversalTemporalAssessment = assessTraversalTemporalConsensus(traversalHistory);
      const characterFacingTemporalAssessment = assessCharacterFacingTemporalConsensus(traversalHistory);
      const traversalMovementState = classifyTraversalMovementState(traversalTemporalAssessment);
      const combatControlSequence = observation.combatControlSequence||
        {status:'unavailable',matches:[],framesUsed:0,verified:false,canDispatch:false};
      const combatUiState=classifyCombatUiState(observation.ocr.text);
      const combatActionGate=classifyCombatActionGate(combatUiState,
        classifyOcrSceneState('',observation.ocr.text),combatControlSequence);
      const perceptionResult = {
        sessionMemory:getSessionMemory(),
        text: observation.ocr.text || '',
        lines,
        script: observation.ocr.script || 'unknown',
        visual: typeof observation.vision === 'string' ? observation.vision : '',
        visionReady: observation.visionReady === true,
        traversalAssessment,
        characterFacingCandidate:traversalAssessment.characterFacingCandidate || {
          status:'unavailable',screenDirection:'unclear',confidence:0,coordinateSpace:'screen_image',
          verified:false,worldHeadingAvailable:false,playerIdentityVerified:false,canGuideMovement:false
        },
        characterFacingTemporalAssessment,
        combatVisionAssessment,
        enemyTargetSequence,
        traversalTemporalAssessment,
        traversalMovementState,
        sceneState: classifyOcrSceneState('', observation.ocr.text),
        // Frame timestamps come from Android elapsedRealtime, not the JS wall clock used by the helper default.
        // The native capture provider already rejects frames older than its freshness window.
        minimapIdentityAssessment: assessMinimapIdentity(getCurrentMapIdentity(), observation.frameCapturedAtMs, provider.getMonotonicTimeMs?.()),
        positionAssessment,
        orientationAssessment,
        headingAssessment,
        markerCorroboration,
        playerIdentityAttestation,
        combatUiState,
        combatActionGate,
        combatStatusSignals: classifyCombatStatusSignals(observation.ocr.text),
        healthBarAnalysis,
        enemyCombatAssessment: assessEnemyCombatState(observation.ocr.text, healthBarAnalysis),
        calibratedCombatControls: matchCombatControlLabels(observation.ocr.lines, getCalibration()),
        combatControlSequence,
        enemyCombatSequence: combatControlSequence.enemySequenceAssessment || {status:'unavailable',verified:false,canGuideCombat:false},
        combatCompletionEvidence: assessCombatCompletionEvidence(observation.ocr.text,
          combatControlSequence.enemySequenceAssessment),
        activeTaskStep:activeTaskStep?{id:activeTaskStep.id,label:activeTaskStep.label,status:activeTaskStep.status}:null,
        mapCandidates
      };
      try { onPerception(perceptionResult); } catch (_) {}
      return perceptionResult;
    };
    const plan = async (perception, { signal } = {}) => {
      const combatGate=perception.combatActionGate||classifyCombatActionGate(perception.combatUiState);
      const traversalSafetyPolicy=assessTraversalSafetyPolicy(perception.traversalTemporalAssessment, perception.traversalMovementState);
      // Keep planning context bounded without dropping safety attestations or frame identity.
      // Large OCR/vision payloads are clipped at field boundaries, never mid-JSON.
      const boundedMapCandidates = (Array.isArray(perception.mapCandidates) ? perception.mapCandidates : [])
        .slice(0, 8)
        .filter(candidate => {
          try { return JSON.stringify(candidate).length <= 1200; } catch (_) { return false; }
        });
      const rawSessionMemory = perception.sessionMemory && typeof perception.sessionMemory === 'object'
        ? perception.sessionMemory : {};
      const boundedSessionMemory = {
        goal: String(rawSessionMemory.goal || '').slice(0, 500),
        visitedMapCandidateIds: Array.isArray(rawSessionMemory.visitedMapCandidateIds)
          ? rawSessionMemory.visitedMapCandidateIds.slice(-20).filter(id => typeof id === 'string').map(id => id.slice(0, 120)) : [],
        visitedMapCandidateCount: Number.isSafeInteger(rawSessionMemory.visitedMapCandidateCount)
          ? rawSessionMemory.visitedMapCandidateCount : 0,
        recentContext: Array.isArray(rawSessionMemory.recentContext)
          ? rawSessionMemory.recentContext.slice(-6).map(item => ({
            capturedAtMs: Number.isFinite(item?.capturedAtMs) ? item.capturedAtMs : null,
            sceneState: String(item?.sceneState || 'unknown').slice(0, 40),
            textSummary: String(item?.textSummary || '').slice(0, 160),
            visualSummary: String(item?.visualSummary || '').slice(0, 160),
            mapCandidateIds: Array.isArray(item?.mapCandidateIds)
              ? item.mapCandidateIds.slice(0, 8).filter(id => typeof id === 'string').map(id => id.slice(0, 120)) : []
          })) : []
      };
      const boundedFeedback = {
        status: String(lastActionFeedback?.status || 'unknown').slice(0, 60),
        detail: String(lastActionFeedback?.detail || '').slice(0, 300)
      };
      const planningEvidence = {
        text: String(perception.text || '').slice(0, 3000),
        lines: Array.isArray(perception.lines) ? perception.lines.slice(0, 32).map(line => ({
          text: String(line?.text || '').slice(0, 240),
          confidence: Number.isFinite(line?.confidence) ? line.confidence : null
        })) : [],
        visual: String(perception.visual || '').slice(0, 3000),
        visionReady: perception.visionReady === true,
        traversalAssessment: perception.traversalAssessment || null,
        combatVisionAssessment: perception.combatVisionAssessment && typeof perception.combatVisionAssessment === 'object'
          ? {
            status:String(perception.combatVisionAssessment.status || 'unknown'),
            targets:Array.isArray(perception.combatVisionAssessment.targets)
              ? perception.combatVisionAssessment.targets.slice(0,4).map(item=>({
                region:item?.region&&[item.region.left,item.region.top,item.region.right,item.region.bottom,
                  item.region.centerX,item.region.centerY].every(Number.isFinite)
                  ?{left:item.region.left,top:item.region.top,right:item.region.right,bottom:item.region.bottom,
                    centerX:item.region.centerX,centerY:item.region.centerY}:null,
                confidence:Number.isFinite(item?.confidence)?item.confidence:null,
                evidence:String(item?.evidence || '').slice(0,160),verified:false
              })) : [],
            frameCapturedAtMs:perception.combatVisionAssessment.frameCapturedAtMs ?? null,
            captureGeneration:perception.combatVisionAssessment.captureGeneration ?? null,
            verified:false,canGuideCamera:false,canGuideCombat:false
          } : null,
        traversalTemporalAssessment: perception.traversalTemporalAssessment || null,
        traversalMovementState: perception.traversalMovementState || null,
        sceneState: perception.sceneState || 'unknown',
        frameCapturedAtMs: perception.frameCapturedAtMs ?? null,
        captureGeneration: perception.captureGeneration ?? null,
        minimapIdentityAssessment: perception.minimapIdentityAssessment || null,
        positionAssessment: perception.positionAssessment || null,
        orientationAssessment: perception.orientationAssessment && typeof perception.orientationAssessment === 'object'
          ? {status:String(perception.orientationAssessment.status||'unknown').slice(0,64),
            available:perception.orientationAssessment.available===true,
            frameCount:Number.isInteger(perception.orientationAssessment.frameCount)?Math.min(12,perception.orientationAssessment.frameCount):0,
            shapeAxisStable:perception.orientationAssessment.shapeAxisStable===true,
            shapeAxisDegrees:Number.isFinite(perception.orientationAssessment.shapeAxisDegrees)?perception.orientationAssessment.shapeAxisDegrees:null,
            shapeAxisPolarity:['positive_axis','negative_axis'].includes(perception.orientationAssessment.shapeAxisPolarity)?perception.orientationAssessment.shapeAxisPolarity:'indeterminate',
            backgroundRelation:String(perception.orientationAssessment.backgroundRelation||'indeterminate').slice(0,48),
            relativeMotionRelation:String(perception.orientationAssessment.relativeMotionRelation||'indeterminate').slice(0,32),
            backgroundRotationMedianDegrees:Number.isFinite(perception.orientationAssessment.backgroundRotationMedianDegrees)?perception.orientationAssessment.backgroundRotationMedianDegrees:null,
            backgroundRotationDirectionConsistent:perception.orientationAssessment.backgroundRotationDirectionConsistent===true,
            nativeCameraRotationCandidate:perception.orientationAssessment.nativeCameraRotationCandidate&&typeof perception.orientationAssessment.nativeCameraRotationCandidate==='object'
              ?{available:perception.orientationAssessment.nativeCameraRotationCandidate.available===true,
                angleDegrees:Number.isFinite(perception.orientationAssessment.nativeCameraRotationCandidate.angleDegrees)?perception.orientationAssessment.nativeCameraRotationCandidate.angleDegrees:null,
                peakScore:Number.isFinite(perception.orientationAssessment.nativeCameraRotationCandidate.peakScore)?perception.orientationAssessment.nativeCameraRotationCandidate.peakScore:0,
                temporalAvailable:perception.orientationAssessment.nativeCameraRotationCandidate.temporalAvailable===true&&
                  perception.orientationAssessment.nativeCameraRotationCandidate.temporalFrameCount===3,
                temporalFrameCount:Number.isSafeInteger(perception.orientationAssessment.nativeCameraRotationCandidate.temporalFrameCount)
                  ?Math.max(0,Math.min(3,perception.orientationAssessment.nativeCameraRotationCandidate.temporalFrameCount)):0,
                temporalNetRotationDegrees:Number.isFinite(perception.orientationAssessment.nativeCameraRotationCandidate.temporalNetRotationDegrees)
                  ?Math.max(-180,Math.min(180,perception.orientationAssessment.nativeCameraRotationCandidate.temporalNetRotationDegrees)):null,
                temporalMedianPeakScore:Number.isFinite(perception.orientationAssessment.nativeCameraRotationCandidate.temporalMedianPeakScore)
                  ?Math.max(0,Math.min(1000000,perception.orientationAssessment.nativeCameraRotationCandidate.temporalMedianPeakScore)):0,
                temporalReason:String(perception.orientationAssessment.nativeCameraRotationCandidate.temporalReason||'unavailable').slice(0,120),
                verified:false,cameraRotationVerified:false,facingDirectionAvailable:false,playerIdentityVerified:false,canGuideMovement:false}
              :null,
            facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,canGuideMovement:false}
          : {status:'unavailable',available:false,facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,canGuideMovement:false},
        headingAssessment: perception.headingAssessment && typeof perception.headingAssessment === 'object'
          ? {status:String(perception.headingAssessment.status||'unknown').slice(0,64),
            worldHeadingCandidateAvailable:perception.headingAssessment.worldHeadingCandidateAvailable===true,
            worldHeadingCandidateDegrees:Number.isFinite(perception.headingAssessment.worldHeadingCandidateDegrees)?perception.headingAssessment.worldHeadingCandidateDegrees:null,
            worldDirectionVector:perception.headingAssessment.worldDirectionVector&&
              Number.isFinite(perception.headingAssessment.worldDirectionVector.x)&&Number.isFinite(perception.headingAssessment.worldDirectionVector.y)
              ?{x:perception.headingAssessment.worldDirectionVector.x,y:perception.headingAssessment.worldDirectionVector.y}:null,
            facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,canGuideMovement:false}
          : {status:'unavailable',worldHeadingCandidateAvailable:false,facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,canGuideMovement:false},
        markerCorroboration: perception.markerCorroboration && typeof perception.markerCorroboration === 'object'
          ? {available:perception.markerCorroboration.available===true,corroborated:perception.markerCorroboration.corroborated===true,
            selectedMarkerMatch:perception.markerCorroboration.selectedMarkerMatch===true,playerIdentityVerified:false,canGuideMovement:false}
          : {available:false,corroborated:false,playerIdentityVerified:false,canGuideMovement:false},
        playerIdentityAttestation: perception.playerIdentityAttestation && typeof perception.playerIdentityAttestation === 'object'
          ? {status:String(perception.playerIdentityAttestation.status||'unknown').slice(0,48),
            confirmedBy:String(perception.playerIdentityAttestation.confirmedBy||'').slice(0,80),
            automatedVerification:false,playerIdentityVerified:false,canGuideMovement:false}
          : null,
        combatUiState: perception.combatUiState || null,
        combatActionGate: combatGate,
        combatStatusSignals: perception.combatStatusSignals || null,
        healthBarAnalysis: perception.healthBarAnalysis || null,
        enemyTargetSequence: perception.enemyTargetSequence && typeof perception.enemyTargetSequence === 'object'
          ? {status:String(perception.enemyTargetSequence.status||'unknown'),framesUsed:Number.isInteger(perception.enemyTargetSequence.framesUsed)?perception.enemyTargetSequence.framesUsed:0,
            persistentTargets:Array.isArray(perception.enemyTargetSequence.persistentTargets)?perception.enemyTargetSequence.persistentTargets.slice(0,4).map(target=>({
              region:target.region&&[target.region.left,target.region.top,target.region.right,target.region.bottom].every(Number.isFinite)?{
                left:target.region.left,top:target.region.top,right:target.region.right,bottom:target.region.bottom}:null,
              framesObserved:Number.isInteger(target.framesObserved)?target.framesObserved:0,
              meanConfidence:Number.isFinite(target.meanConfidence)?target.meanConfidence:null,verified:false
            })):[],verified:false,canGuideCamera:false,canGuideCombat:false}
          : {status:'unavailable',framesUsed:0,persistentTargets:[],verified:false,canGuideCamera:false,canGuideCombat:false},
        enemyCombatAssessment: perception.enemyCombatAssessment && typeof perception.enemyCombatAssessment === 'object'
          ? {
            status: String(perception.enemyCombatAssessment.status || 'unknown'),
            opponentCount: Number.isInteger(perception.enemyCombatAssessment.opponentCount)
              ? perception.enemyCombatAssessment.opponentCount : null,
            targetAlignmentStatus: String(perception.enemyCombatAssessment.targetAlignmentStatus || 'unavailable'),
            targetRegions: Array.isArray(perception.enemyCombatAssessment.targetRegionCandidates)
              ? perception.enemyCombatAssessment.targetRegionCandidates.slice(0, 4).map(region => ({
                left: Number.isFinite(region?.left) ? region.left : null,
                top: Number.isFinite(region?.top) ? region.top : null,
                right: Number.isFinite(region?.right) ? region.right : null,
                bottom: Number.isFinite(region?.bottom) ? region.bottom : null,
                centerX: Number.isFinite(region?.centerX) ? region.centerX : null,
                centerY: Number.isFinite(region?.centerY) ? region.centerY : null
              })) : [],
            targetAlignmentVerified: false,
            canGuideCamera: false,
            canGuideCombat: false
          } : null,
        calibratedCombatControls: perception.calibratedCombatControls || null,
        combatControlSequence: perception.combatControlSequence && typeof perception.combatControlSequence === 'object'
          ? {
            status: String(perception.combatControlSequence.status || 'unknown'),
            framesUsed: Number.isInteger(perception.combatControlSequence.framesUsed)
              ? perception.combatControlSequence.framesUsed : 0,
            matches: Array.isArray(perception.combatControlSequence.matches)
              ? perception.combatControlSequence.matches.slice(0, 8).map(match => ({
                control: String(match?.control || '').slice(0, 24),
                text: String(match?.text || '').slice(0, 80),
                status: String(match?.status || 'unknown'),
                framesObserved: Number.isInteger(match?.framesObserved) ? match.framesObserved : 0
              })) : [],
            verified: perception.combatControlSequence.verified === true,
            canDispatch: perception.combatControlSequence.canDispatch === true
          } : null,
        enemyCombatSequence: perception.enemyCombatSequence && typeof perception.enemyCombatSequence === 'object'
          ? {
            status: String(perception.enemyCombatSequence.status || 'unknown'),
            opponentCount: Number.isInteger(perception.enemyCombatSequence.opponentCount)
              ? perception.enemyCombatSequence.opponentCount : null,
            frameCounts: Array.isArray(perception.enemyCombatSequence.frameCounts)
              ? perception.enemyCombatSequence.frameCounts.slice(0, 8) : [],
            visibleCountPath: Array.isArray(perception.enemyCombatSequence.visibleCountPath)
              ? perception.enemyCombatSequence.visibleCountPath.slice(0, 8) : [],
            countTransitions: Array.isArray(perception.enemyCombatSequence.countTransitions)
              ? perception.enemyCombatSequence.countTransitions.slice(0, 7).map(item => ({
                from: Number.isInteger(item?.from) ? item.from : null,
                to: Number.isInteger(item?.to) ? item.to : null,
                direction: ['decreasing','increasing'].includes(item?.direction) ? item.direction : 'unknown'
              })) : [],
            countTrend: ['decreasing','increasing','changing_or_noisy','approximately_stable','not_measurable']
              .includes(perception.enemyCombatSequence.countTrend)
              ? perception.enemyCombatSequence.countTrend : 'not_measurable',
            framesUsed: Number.isInteger(perception.enemyCombatSequence.framesUsed)
              ? perception.enemyCombatSequence.framesUsed : 0,
            stableAcrossFrames: perception.enemyCombatSequence.stableAcrossFrames === true,
            possibleTemporaryOcclusion: perception.enemyCombatSequence.possibleTemporaryOcclusion === true,
            verified: perception.enemyCombatSequence.verified === true,
            canGuideCombat: perception.enemyCombatSequence.canGuideCombat === true
          } : null,
        combatCompletionEvidence: perception.combatCompletionEvidence || null,
        activeTaskStep: perception.activeTaskStep || null,
        mapCandidates: boundedMapCandidates,
        sessionMemory: boundedSessionMemory
      };
      const planningEvidenceJson = JSON.stringify(planningEvidence);
      if (planningEvidenceJson.length > 10000) {
        throw new Error('بيانات الإدراك المنظمة تجاوزت حد التخطيط الآمن؛ أوقف التخطيط بدلاً من إسقاط أدلة التحقق.');
      }
      if(combatGate.allowGameInput!==true)return {type:'wait',durationMs:500};
      if(traversalSafetyPolicy.forceWait===true)return {type:'wait',durationMs:700};
      const prompt = [
        'أنت وكيل يتحكم في لعبة على شاشة Android.',
        'استخدم وصف الرؤية متعدد الوسائط إن توفر لفهم الأيقونات وتخطيط المشهد، واستخدم OCR للنصوص ومربعاتها. لا تفترض عناصر غير ظاهرة ولا تتعامل مع وصف الرؤية كدليل على إحداثيات الضغط.',
        'أعد كائن JSON واحداً فقط دون Markdown.',
        'الأفعال المسموحة: tap_button مع interact فقط عند ظهور خيار تفاعل واضح في OCR؛ move_vector للحركة؛ camera_drag للكاميرا؛ move_and_camera للحركة والكاميرا بالتزامن؛ wait من 100 إلى 1000ms؛ أو done:true.',
        'التسلق في Genshin جزء من منظومة الحركة وليس زراً مستقلاً: لا تقترح tap_button باسم climb ولا تضف زر تسلق. يبدأ التسلق تلقائياً عند ملامسة سطح قابل للتسلق أثناء توجيه الحركة نحوه؛ مثّل الاقتراب من الجدار واتجاه الصعود كمتجه حركة عادي فقط عندما يظهر السطح والتلامس بوضوح في المشهد. نسّق الكاميرا مع الحركة عبر move_and_camera عند الحاجة لإبقاء مسار التسلق مرئياً، ولا تستنتج اتجاه اللاعب من دوران الكاميرا وحده. راقب التحمل عبر الإطارات المتتابعة؛ عند التحمل الحرج انتظر وأعد الرصد، وعند انخفاضه أو تناقصه اقترح دفعة صغيرة قصيرة فقط إذا اجتازت كل بوابات التحقق المستقلة. إذا لم يظهر سطح مناسب أو لم تتضح حالة التلامس، اختر wait ولا تخترع مساراً.',
        'تقييم traversalTemporalAssessment يجمع ثلاثة إطارات متتابعة فقط، ويصنف traversalMovementState حالات الأرض والتسلق والهواء والسباحة أو تعارض الإطارات. هذه الحالات تشخيصية ولا تثبت هوية اللاعب أو سلامة المسار ولا تمنح إذناً بالحركة. لا تستخدم وصف الرؤية أو اتجاه الجدار أو اتجاه الشاشة لاختيار متجه حركة. لا تصدر move_vector أو move_and_camera إلا إذا اجتازت أدلة الموقع والاتجاه وهوية اللاعب جميع شروط التحقق المستقلة المذكورة أدناه؛ عند غياب أي شرط اختر wait. عند ظهور تسلق أو قرب حافة أو انخفاض التحمل، التزم ببوابة traversal وبقرار التوقف وإعادة الرصد؛ لا تتجاوزها بتقصير الإيماءة أو تغيير الكاميرا.',
        'لا تصدر move_vector أو move_and_camera إلا بعد تحقق شروط الموقع والاتجاه وهوية اللاعب كاملة؛ وإلا فالحركة ممنوعة حتى لو بدا اتجاه الشاشة أو الجدار واضحاً. عند تحقق الشروط فقط، استخدم متجهات x و y ضمن -0.5 إلى 0.5، وللحركة المتزامنة متجهات dx و dy ضمن -0.5 إلى 0.5 ومدة 300 إلى 800ms. camera_drag مستقل عن حركة الشخصية ويظل محكوماً بمعايرة الكاميرا وحدودها. يمكن اقتراح tap_button لأزرار attack وskill وburst فقط إذا ظهرت تسميتها قرب نقطة المعايرة نفسها بثبات عبر ثلاثة إطارات حديثة؛ أما jump وdash فهما تغييران في مسار الحركة ولا يُقترحان ولا يُنفذان إلا بعد اجتياز بوابة الحركة المستقلة للموقع والاتجاه وهوية اللاعب والرؤية. سيعيد runtime التحقق من تطابق الزر قبل الإرسال. لا تستخدم هذه الأزرار عند غياب التطابق أو ظهور شاشة نتيجة/اختيار.',
        'combatVisionAssessment يصف صناديق أجسام مرشحة من إطار واحد، بينما enemyTargetSequence يلخص التطابق المكاني التقريبي عبر ثلاثة إطارات متتابعة. التكرار لا يثبت هوية العدو أو اتجاهه أو موقعه العالمي؛ لا تستخدم أيّاً منهما وحده لتوجيه الكاميرا أو القتال. تبقى verified:false وcanGuideCamera:false وcanGuideCombat:false. إذا ظهر مرشح مستمر، اطلب ملاحظة بصرية أحدث وتحققاً مستقلاً من اتجاه الكاميرا بدلاً من إصدار حركة تصويب.',
        'تسلسل مرشحات أجسام الخصوم: '+JSON.stringify(perception.enemyTargetSequence||{status:'unavailable',persistentTargets:[],verified:false,canGuideCamera:false,canGuideCombat:false}),
        'أدلة اتجاه الكاميرا الحالية: '+JSON.stringify({orientation:perception.orientationAssessment||null,heading:perception.headingAssessment||null,markerCorroboration:perception.markerCorroboration||null,playerIdentity:perception.playerIdentityAttestation||null}),
        'تسلسل دوران قطاع الرؤية في الخريطة المصغرة هو مؤشر دوران كاميرا تشخيصي من ثلاثة إطارات فقط؛ temporalNetRotationDegrees يصف تغير قطاع الرؤية لا اتجاه مواجهة اللاعب ولا اتجاه الحركة. لا تعكس الإشارة ولا تحولها إلى متجه حركة أو تصويب. عند غياب التسلسل أو عدم اتساقه اعتبر الاتجاه مجهولاً. تبقى cameraRotationVerified وfacingDirectionAvailable وplayerIdentityVerified وcanGuideMovement=false.',
        'قارن تشخيص محور الشكل ودوران الخلفية مع مرشح اتجاه الخريطة فقط كتحليل اتساق؛ اختلاف العلاقة أو غياب أي عنصر يعني اتجاه غير محسوم. حتى عند توافقها لا تعتبرها تحققاً لاتجاه الكاميرا أو مقدمة الشخصية أو هوية اللاعب، ولا تستخدمها لتصويب آلي. cameraRotationVerified وfacingDirectionAvailable وplayerIdentityVerified تبقى false حتى يتوفر تحقق مستقل فعلي.' ,
        'مناطق أشرطة صحة الخصوم المرصودة يدوياً هي مرشحات موضعية داخل الصورة فقط؛ لا تساوِ بينها وبين صندوق جسم الخصم أو مركزه أو اتجاه التصويب. targetAlignmentVerified وcanGuideCamera وcanGuideCombat تبقى false؛ لا تحرك الكاميرا ولا تصدر هجوماً اعتماداً عليها. استخدمها للتلخيص فقط وانتظر أدلة مستقلة مرتبطة بالإطار نفسه.',
        'استخدم فقط مناطق الحركة والكاميرا والأزرار التي توفرها معايرة الهاتف. لا تنشئ إحداثيات مطلقة ولا تستخدم لوحة مفاتيح الكمبيوتر. إذا لم يكن الاتجاه واضحاً، أعد wait لمدة 500ms.',
        'اللعبة: ' + gameName,
        'الهدف: ' + currentGoal,
        'الخطوة الفرعية النشطة: ' + JSON.stringify(perception.activeTaskStep||null),
        'اربط مرشّح الخريطة بالخطوة النشطة فقط إذا كانت taskStepMatch:true؛ المرشّحات غير المرتبطة لا تُعامل كأهداف للخطوة. التطابق النصي في الفهرس يظل اقتراحاً غير مؤكد ولا يثبت وجود الموقع.',
        'قبل اختيار أي فعل، اربط الهدف بعلامة مرئية حالية من OCR أو الرؤية. اذكر في الخطة داخلياً ما الدليل المرئي الذي يبرر الفعل؛ إذا لم يوجد دليل واضح فاختر wait ولا تخترع موقعاً أو مهمة أو عنصراً.',
        'لا تُرجع done:true لمجرد تغير النص أو المشهد أو اختفاء عنصر؛ لا تعتبر الهدف مكتملاً إلا إذا ظهرت علامة واجهة صريحة ومباشرة تخص الهدف، وسيجري التحقق منها بشكل مستقل. إذا لم تستطع تحديد علامة اكتمال واضحة فاستمر بالملاحظة أو انتظر.',
        'نتائج فهرس الخريطة (إن وجدت) هي مرشّحات بحث فقط وليست إثباتاً لموقع اللاعب أو لاتجاه الطريق. لا تختَر نقطة انتقال ولا تتحرك نحو مرشّح اعتماداً على الفهرس وحده؛ اشترط تطابق اسم ظاهر ودليلاً بصرياً مباشراً على موضع اللاعب والوجهة.',
        'لا تستخدم اتجاه أو مسافة مرشّح إلا إذا احتوى positionAssessment على verified:true وcanGuideMovement:true؛ هذا يتطلب إحداثيات لاعب حديثة من calibrated_minimap، وثقة كافية، وتطابق mapId والمنطقة والطابق. لا تستنتج هذه البيانات من OCR أو التخمين. إذا غاب التقييم الموثق فانتظر ولا تتحرك.',
        'لا تنفذ move_vector إلا إذا كان positionAssessment موثوقاً ومطابقاً لإطار الملاحظة وهوية الخريطة، وكان headingAssessment يحتوي verified:true وcanGuideMovement:true وfacingDirectionAvailable:true وcameraRotationVerified:true وplayerIdentityVerified:true على إطار وهوية الخريطة نفسيهما، واجتاز المدقق المستقل. محور شكل المؤشر أو توافقه مع حركة نسبية لا يثبت اتجاه مواجهة اللاعب؛ غياب أي شرط يعني الانتظار.',
        'لا تستنتج أسماء المهام أو نقاط الطريق أو عناصر العالم من المعرفة العامة وحدها؛ استخدم ما يظهر في الإطار الحالي فقط، وميّز بين النص المقروء والوصف البصري غير المؤكد.',
        'ملاحظات ما بعد الإجراء السابق (تغير نصي لا يثبت نجاح هدف اللعبة): ' + JSON.stringify(boundedFeedback),
        'إذا كانت sceneState تساوي loading أو menu أو dialogue فلا تنفذ أي إدخال يغيّر اللعبة؛ أعد wait قصيراً ثم أعد الملاحظة. لا تفترض أن ظهور قائمة أو حوار يعني أن اختياراً مناسباً للهدف ظاهر.', 
        'حالة OCR والرؤية المنظمة والمحدودة: ' + planningEvidenceJson
      ].join('\n');
      // A malformed model response is a planning failure, not an action.
      // Retry generation once with stricter JSON guidance; execution remains downstream
      // of parsing and the normal action validators, so this cannot dispatch twice.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (signal && signal.aborted) throw new Error('تم إيقاف التخطيط قبل طلب استجابة جديدة');
        const retryPrompt = attempt === 0 ? prompt : [
          prompt,
          'كانت الاستجابة السابقة غير قابلة للتحليل كـ JSON. أعد المحاولة مرة واحدة فقط.',
          'أخرج كائن JSON واحداً صالحاً وفق مخطط الأفعال المحدد، دون Markdown أو شرح أو نص إضافي.',
          'إذا لم تتوفر أدلة مرئية كافية، أخرج {"type":"wait","durationMs":500}.'
        ].join('\n');
        const raw = await provider.generateText(retryPrompt, { signal });
        try {
          return parsePlan(raw);
        } catch (error) {
          if (attempt === 1 || (signal && signal.aborted)) throw error;
        }
      }
      throw new Error('تعذر إنشاء خطة JSON صالحة');
    };
    const execute = async (action, { observation, perception, signal } = {}) => {
      if (action.type === 'wait') return;
      // Defense in depth: do not rely solely on planner/validator gating.
      // Re-check edge and movement transitions immediately before any Android dispatch.
      const executionTraversalPolicy = assessTraversalSafetyPolicy(
        perception?.traversalTemporalAssessment, perception?.traversalMovementState);
      if (executionTraversalPolicy.forceWait === true) {
        lastActionFeedback = {
          status: 'traversal_transition_pause',
          detail: 'رُصد اقتراب من حافة أو انتقال في وضع الحركة؛ أُوقف إرسال الإيماءة حتى استقرار الرصد.'
        };
        throw new Error(lastActionFeedback.detail);
      }
      if (signal && signal.aborted) throw new Error('تم إيقاف الوكيل قبل تنفيذ الإجراء');
      if (!observation || typeof observation.frame !== 'string' ||
          !observation.frame.startsWith('data:image/') || observation.frame.length <= 20) {
        throw new Error('لا توجد صورة مرجعية صالحة مرتبطة بالخطة؛ أُلغي الإجراء');
      }
      // A frame that stopped updating during planning is not safe input evidence.
      // Expire the observation and require the user to arm control again.
      const observationAgeMs=Date.now()-Number(observation.observedAtWallClockMs);
      if(!Number.isFinite(observationAgeMs)||observationAgeMs<0||observationAgeMs>1500){
        try{onInputDisarm();}catch(_){}
        lastActionFeedback={status:'stale_frame',detail:'انقطع تحديث إطار الشاشة أو تأخر التخطيط؛ أُوقف التحكم ويلزم تفعيله يدوياً بعد رصد جديد.'};
        throw new Error(lastActionFeedback.detail);
      }
      // Planning may take seconds. Never dispatch an action if the live screen
      // changed after the OCR/vision observation used to produce that plan.
      const currentFrameIdentity=readFrameIdentity();
      const expectedFrameIdentity={dataUrl:observation.frame,capturedAtMs:observation.frameCapturedAtMs,
        captureGeneration:observation.captureGeneration};
      if (!sameFrameIdentity(expectedFrameIdentity,currentFrameIdentity)) {
        try{onInputDisarm();}catch(_){}
        lastActionFeedback={status:'screen_changed',detail:'تغيرت صورة الشاشة أو توقيتها أو جلسة الالتقاط بعد التخطيط؛ أُوقف التحكم ويلزم تفعيله يدوياً بعد ملاحظة جديدة.'};
        throw new Error(lastActionFeedback.detail);
      }
      if (typeof observation.calibrationSnapshot !== 'string' ||
          JSON.stringify(getCalibration()) !== observation.calibrationSnapshot) {
        try{onInputDisarm();}catch(_){}
        lastActionFeedback={status:'calibration_changed',detail:'تغيرت معايرة الشاشة؛ أُوقف التحكم ويلزم تفعيله يدوياً بعد مراجعة المعايرة.'};
        throw new Error(lastActionFeedback.detail);
      }
      if (!isInputArmed()) throw new Error('التحكم غير مسلح بموافقة المستخدم');
      if (signal && signal.aborted) throw new Error('تم إيقاف الوكيل قبل تنفيذ الإجراء');
      // Verify that the native terminal-outcome observer exists before dispatch;
      // otherwise Android could receive an unmonitored gesture.
      if (typeof provider.waitForGestureCompletion !== 'function') {
        try{onInputDisarm();}catch(_){}
        lastActionFeedback={status:'gesture_outcome_unavailable',
          detail:'لا تتوفر متابعة نتيجة إيماءة Android؛ أُوقف التحكم قبل إرسال أي إدخال.'};
        throw new Error(lastActionFeedback.detail);
      }
      const temporal = perception?.traversalTemporalAssessment;
      const movementState = perception?.traversalMovementState;
      const traversalContext = movementState?.state === 'climbing_candidate' ? {
        state: 'climbing',
        consensusReady: temporal?.status === 'repeated_climbing_visual_candidate' &&
          temporal?.framesUsed === 3 && temporal?.movementMode === 'climbing' &&
          temporal?.climbableSurface === 'yes' && temporal?.surfaceContact === 'contact',
        frameEvidence: temporal?.frameEvidence,
        captureGeneration: temporal?.captureGeneration,
        staminaRatio: temporal?.staminaFraction,
        staminaStatus: temporal?.staminaStatus,
        staminaTrend: temporal?.staminaTrend
      } : undefined;
      const dispatchAction = traversalContext && ['move_vector','move_and_camera'].includes(action.type)
        ? { ...action, traversalContext } : action;
      const requireTraversal = !!traversalContext &&
        ['move_vector','move_and_camera'].includes(action.type);
      let currentCaptureGen = null;
      let nowMs = null;
      if (requireTraversal) {
        const getCaptureContextGeneration = provider?.getCaptureContextGeneration;
        const getMonotonicTimeMs = provider?.getMonotonicTimeMs;
        const captureGeneration = typeof getCaptureContextGeneration === 'function'
          ? getCaptureContextGeneration.call(provider) : null;
        const monotonicTimeMs = typeof getMonotonicTimeMs === 'function'
          ? getMonotonicTimeMs.call(provider) : null;
        if (!Number.isSafeInteger(captureGeneration) || captureGeneration < 0 ||
            !Number.isSafeInteger(monotonicTimeMs) || monotonicTimeMs < 0) {
          try{onInputDisarm();}catch(_){}
          lastActionFeedback = {
            status:'traversal_live_capture_context_unavailable',
            detail:'تعذر التحقق من جيل الالتقاط والساعة الحية للتسلق؛ أُوقف التحكم.'
          };
          throw new Error(lastActionFeedback.detail);
        }
        currentCaptureGen = captureGeneration;
        nowMs = monotonicTimeMs;
      }
      const dispatchOptions = { currentCaptureGen, nowMs, requireTraversal };
      const result = touchActions.dispatch(dispatchAction, getCalibration(), provider, dispatchOptions);
      if (!result.accepted || result.dispatched !== true) {
        try{onInputDisarm();}catch(_){}
        lastActionFeedback={status:'gesture_dispatch_rejected',
          detail:'رفض Android الإيماءة أو تعذر تأكيد إرسالها؛ أُوقف التحكم.'};
        throw new Error(lastActionFeedback.detail + ' ' + (result.reason || 'dispatch_not_confirmed'));
      }
      const gestureOutcome = await provider.waitForGestureCompletion({ signal });
      if (!gestureOutcome || gestureOutcome.completed !== true || gestureOutcome.status !== 'completed') {
        try{onInputDisarm();}catch(_){}
        lastActionFeedback = {
          status: 'gesture_' + (gestureOutcome?.status || 'unconfirmed'),
          detail: 'لم تكتمل إيماءة Android أو انقطعت خدمة الإدخال؛ أُوقف التحكم وإرسال الأوامر التالية'
        };
        throw new Error(lastActionFeedback.detail);
      }
      // Frame timestamps use Android elapsedRealtime; compare against the same
      // monotonic clock, never JavaScript Date.now() (wall-clock epoch).
      const gestureCompletedAtMs = Number(provider.getMonotonicTimeMs?.());
      if (!Number.isFinite(gestureCompletedAtMs) || gestureCompletedAtMs < 0) {
        try { onInputDisarm(); } catch (_) {}
        lastActionFeedback = {
          status: 'monotonic_clock_unavailable',
          detail: 'تعذر مطابقة وقت اكتمال الإيماءة مع ساعة التقاط الشاشة؛ أُوقف التحكم.'
        };
        throw new Error(lastActionFeedback.detail);
      }
      lastGestureCompletedAtMs = gestureCompletedAtMs;
    };
    const verifyAction = async (action, { signal, observation } = {}) => {
      // Verification must use a frame captured strictly after the observation that produced the action.
      // A stable but old frame is not evidence that the game reacted.
      if (action.type !== 'wait' && !isInputArmed()) return false;
      const observedAt = Number(observation?.frameCapturedAtMs);
      if (!Number.isFinite(observedAt)) {
        lastActionFeedback = { status: 'stale_frame', detail: 'وقت صورة الملاحظة غير صالح؛ لا يمكن تأكيد استجابة اللعبة' };
        return false;
      }
      // Screen capture can arrive slightly after the Android gesture callback.
      // Wait briefly for a genuinely newer frame instead of failing on the first read.
      const requiredAfterMs = action.type === 'wait' || !Number.isFinite(lastGestureCompletedAtMs)
        ? observedAt : Math.max(observedAt, lastGestureCompletedAtMs);
      const frameWaitStartedAt = Date.now();
      let capturedAtBeforeOcr = Number(provider.getLatestFrameCapturedAtMs?.());
      while ((!Number.isFinite(capturedAtBeforeOcr) || capturedAtBeforeOcr <= requiredAfterMs) &&
          Date.now() - frameWaitStartedAt < 2500) {
        if (signal?.aborted) return false;
        await new Promise(resolve => setTimeout(resolve, 100));
        capturedAtBeforeOcr = Number(provider.getLatestFrameCapturedAtMs?.());
      }
      if (!Number.isFinite(capturedAtBeforeOcr) || capturedAtBeforeOcr <= requiredAfterMs) {
        lastActionFeedback = { status: 'stale_frame', detail: 'لم تصل صورة ملتقطة بعد اكتمال الإيماءة خلال مهلة التحقق؛ لا يمكن تأكيد استجابة اللعبة' };
        return false;
      }
      const frameIdentityBeforeOcr=readFrameIdentity();
      const frameBeforeOcr=frameIdentityBeforeOcr?.dataUrl;
      if (!frameIdentityBeforeOcr || typeof frameBeforeOcr !== 'string' ||
          !frameBeforeOcr.startsWith('data:image/') || frameBeforeOcr.length <= 20) return false;
      let afterOcr;
      try {
        afterOcr = await provider.recognizeLatestFrame({ signal });
      } catch (_) {
        lastActionFeedback = { status: 'inconclusive', detail: 'تعذر إعادة قراءة OCR بعد الإجراء' };
        return false;
      }
      const frameIdentityAfterOcr=readFrameIdentity();
      const frameAfterOcr=frameIdentityAfterOcr?.dataUrl;
      const capturedAtAfterOcr=Number(frameIdentityAfterOcr?.capturedAtMs);
      if (!sameFrameIdentity(frameIdentityBeforeOcr,frameIdentityAfterOcr) ||
          typeof frameAfterOcr !== 'string' || !frameAfterOcr.startsWith('data:image/') ||
          frameAfterOcr.length <= 20 || frameBeforeOcr !== frameAfterOcr ||
          !Number.isFinite(capturedAtAfterOcr) || capturedAtAfterOcr <= requiredAfterMs ||
          capturedAtAfterOcr !== capturedAtBeforeOcr) return false;
      if (!afterOcr || typeof afterOcr.text !== 'string' || !Array.isArray(afterOcr.lines)) return false;
      const beforeText = typeof lastObservedOcrText === 'string' ? lastObservedOcrText : '';
      const afterText = afterOcr.text.trim();
      const sceneState = classifyOcrSceneState(beforeText, afterText);
      const sceneDetail = ({
        same_scene: 'وصل إطار جديد لكن نص OCR لم يتغير؛ هذا لا يثبت نجاح الإجراء',
        text_changed: 'وصل إطار جديد وتغير نص OCR؛ هذا لا يثبت نجاح الهدف',
        dialogue: 'ظهرت عبارة حوار؛ أوقف التخطيط الآلي حتى تُراجع الواجهة',
        completion_text_unverified: 'ظهرت عبارة اكتمال محتملة؛ يلزم تحقق مستقل من الهدف',
        menu: 'ظهرت قائمة؛ أوقف التحكم حتى تُراجع الواجهة',
        loading: 'ظهرت حالة تحميل؛ أوقف التحكم وانتظر مراجعة الحالة',
        unknown: 'لا توجد أدلة OCR كافية لتصنيف المشهد'
      })[sceneState] || 'حالة المشهد غير معروفة';
      lastActionFeedback = {
        status: 'observed_unconfirmed',
        sceneState,
        detail: sceneDetail
      };
      lastObservedOcrText = afterText;
      // A fresh frame permits replanning, but never counts as proof that the
      // requested game action or objective succeeded. Ambiguous transitions stop.
      return sceneState === 'same_scene' || sceneState === 'text_changed';
    };
    const validateAction = async (action, context) => {
      // Waiting has no device side effect and remains safe while input is disarmed.
      if (action && action.type === 'wait') {
        return Number.isInteger(action.durationMs) && action.durationMs >= 100 && action.durationMs <= 1000;
      }
      // Re-check the combat gate at dispatch validation, not only during planning.
      // A stale or model-proposed action must never bypass a newly detected combat UI.
      const combatGate=context?.perception?.combatActionGate||
        classifyCombatActionGate(context?.perception?.combatUiState,
          context?.perception?.sceneState||'unknown');
      if(combatGate.allowGameInput!==true)return false;
      // Only the runtime's declared, bounded action vocabulary may reach the
      // touch adapter. Raw tap/swipe payloads bypass semantic button checks.
      if (!action || !['tap_button','move_vector','camera_drag','move_and_camera'].includes(action.type)) return false;
      if (!isInputArmed()) return false;
      // Menus and dialogue require a fresh explicit user-directed decision;
      // do not continue movement/camera exploration under a changed interface.
      if (['loading', 'menu', 'dialogue'].includes(context.perception.sceneState)) return false;
      const traversalPolicy = assessTraversalSafetyPolicy(context.perception.traversalTemporalAssessment, context.perception.traversalMovementState);
      if (traversalPolicy.forceWait === true) return false;
      if (traversalPolicy.cautiousMovement === true &&
          (action.type === 'move_vector' || action.type === 'move_and_camera')) {
        const movementMagnitude = Math.hypot(action.x, action.y);
        const cameraMagnitude = action.type === 'move_and_camera'
          ? Math.hypot(action.dx, action.dy) : 0;
        if (movementMagnitude > 0.2 || cameraMagnitude > 0.2 ||
            (action.type === 'move_and_camera' && action.durationMs !== 300) ||
            (action.type === 'move_vector' && action.durationMs !== undefined && action.durationMs !== 300)) return false;
      }

      if (action.type === 'tap_button') {
        if (['attack','skill','burst','jump','dash'].includes(action.button)) {
          const sequence=context.perception.combatControlSequence;
          // Both timestamps use Android elapsed realtime; Date.now() is a different clock.
          const latestCombatFrameAt=typeof provider.getLatestFrameCapturedAtMs==='function'
            ?Number(provider.getLatestFrameCapturedAtMs()):NaN;
          const sequenceAgeMs=sequence&&Number.isFinite(sequence.capturedAtMs)&&
            Number.isFinite(latestCombatFrameAt)
            ?latestCombatFrameAt-sequence.capturedAtMs:Infinity;
          const candidate=sequence&&sequence.status==='persistent_candidates_unverified'&&
            sequence.framesUsed>=3&&sequenceAgeMs>=0&&sequenceAgeMs<=1500&&
            Number.isFinite(sequence.capturedAtMs)&&
            Array.isArray(sequence.matches)&&sequence.matches.some(match=>
              match&&match.control===action.button&&match.status==='persistent_unverified'&&
              match.framesObserved>=3&&Number.isFinite(match.maxCenterDrift)&&
              match.maxCenterDrift<=0.035);
          if(combatGate.status!=='combat_controls_sequence_stable_unverified'||!candidate)return false;
          // Jump and dash alter player traversal; OCR button recognition alone
          // is not an independent movement authorization.
          if(action.button==='jump'||action.button==='dash'){
            const corroboration=context.perception.markerCorroboration;
            const position=context.perception.positionAssessment;
            const heading=context.perception.headingAssessment;
            const frameAt=context.perception.frameCapturedAtMs;
            const map=context.perception.minimapIdentityAssessment;
            if(!corroboration||corroboration.available!==true||corroboration.corroborated!==true||
              corroboration.selectedMarkerMatch!==true||corroboration.playerIdentityVerified!==false||
              corroboration.frameCapturedAtMs!==frameAt)return false;
            if(!position||position.verified!==true||position.canGuideMovement!==true||
              !Number.isFinite(position.confidence)||position.confidence<0.9||
              position.frameCapturedAtMs!==frameAt||position.mapId!==map?.mapId||
              position.region!==map?.region||position.floor!==map?.floor)return false;
            if(!heading||heading.verified!==true||heading.canGuideMovement!==true||
              heading.facingDirectionAvailable!==true||heading.cameraRotationVerified!==true||
              heading.playerIdentityVerified!==true||heading.frameCapturedAtMs!==frameAt||
              heading.mapId!==map?.mapId||heading.region!==map?.region||heading.floor!==map?.floor)return false;
            if(context.perception.visionReady!==true||typeof context.perception.visual!=='string'||
              !context.perception.visual.trim())return false;
          }
          return true;
        }
        if (action.button !== 'interact') return false;
        const visibleChoice = /^(?:play|talk(?: to [\p{L}\p{N} '’.-]{1,80})?|continue|confirm|interact|ابدأ|تحدث(?: مع .{1,60})?|متابعة|تأكيد|تفاعل)[.!…؟]*$/iu;
        return context.perception.lines.some(line =>
          typeof line.text === 'string' && visibleChoice.test(line.text.trim())
        );
      }
      if (action.type === 'move_vector') {
        const corroboration=context.perception.markerCorroboration;
        const position=context.perception.positionAssessment;
        const heading=context.perception.headingAssessment;
        // Cross-detector agreement is a prerequisite, not proof of player identity.
        // It must belong to this exact frame; position and heading still require
        // their separate independent verification gates below.
        if (!corroboration || corroboration.available !== true || corroboration.corroborated !== true ||
            corroboration.selectedMarkerMatch !== true || corroboration.playerIdentityVerified !== false ||
            corroboration.frameCapturedAtMs !== context.perception.frameCapturedAtMs) return false;
        if (!position || position.verified !== true || position.canGuideMovement !== true ||
            !Number.isFinite(position.confidence) || position.confidence < 0.9 ||
            position.frameCapturedAtMs !== context.perception.frameCapturedAtMs ||
            position.mapId !== context.perception.minimapIdentityAssessment?.mapId ||
            position.region !== context.perception.minimapIdentityAssessment?.region ||
            position.floor !== context.perception.minimapIdentityAssessment?.floor) return false;
        if (!heading || heading.verified !== true || heading.canGuideMovement !== true ||
            heading.facingDirectionAvailable !== true || heading.cameraRotationVerified !== true ||
            heading.playerIdentityVerified !== true ||
            heading.frameCapturedAtMs !== context.perception.frameCapturedAtMs ||
            heading.mapId !== context.perception.minimapIdentityAssessment?.mapId ||
            heading.region !== context.perception.minimapIdentityAssessment?.region ||
            heading.floor !== context.perception.minimapIdentityAssessment?.floor) return false;
        if (context.perception.visionReady !== true || typeof context.perception.visual !== 'string' || !context.perception.visual.trim()) return false;
        if (!Number.isFinite(action.x) || !Number.isFinite(action.y) ||
            Math.abs(action.x) > 0.5 || Math.abs(action.y) > 0.5 ||
            Math.hypot(action.x, action.y) > 0.5 ||
            (action.durationMs !== undefined &&
             (!Number.isInteger(action.durationMs) || action.durationMs < 300 || action.durationMs > 800))) return false;
      }
      if (action.type === 'move_and_camera') {
        const corroboration=context.perception.markerCorroboration;
        const position=context.perception.positionAssessment;
        const heading=context.perception.headingAssessment;
        if (!corroboration || corroboration.available !== true || corroboration.corroborated !== true ||
            corroboration.selectedMarkerMatch !== true || corroboration.playerIdentityVerified !== false ||
            corroboration.frameCapturedAtMs !== context.perception.frameCapturedAtMs) return false;
        if (!position || position.verified !== true || position.canGuideMovement !== true ||
            !Number.isFinite(position.confidence) || position.confidence < 0.9 ||
            position.frameCapturedAtMs !== context.perception.frameCapturedAtMs ||
            position.mapId !== context.perception.minimapIdentityAssessment?.mapId ||
            position.region !== context.perception.minimapIdentityAssessment?.region ||
            position.floor !== context.perception.minimapIdentityAssessment?.floor) return false;
        if (!heading || heading.verified !== true || heading.canGuideMovement !== true ||
            heading.facingDirectionAvailable !== true || heading.cameraRotationVerified !== true ||
            heading.playerIdentityVerified !== true ||
            heading.frameCapturedAtMs !== context.perception.frameCapturedAtMs ||
            heading.mapId !== context.perception.minimapIdentityAssessment?.mapId ||
            heading.region !== context.perception.minimapIdentityAssessment?.region ||
            heading.floor !== context.perception.minimapIdentityAssessment?.floor) return false;
        if (context.perception.visionReady !== true || typeof context.perception.visual !== 'string' ||
            !context.perception.visual.trim()) return false;
        const vectors = [action.x, action.y, action.dx, action.dy];
        if (!vectors.every(Number.isFinite) || vectors.some(value => Math.abs(value) > 0.5) ||
            Math.hypot(action.x, action.y) > 0.5 || Math.hypot(action.dx, action.dy) > 0.5 ||
            !Number.isInteger(action.durationMs) || action.durationMs < 300 || action.durationMs > 800) return false;
      }
      if (action.type === 'camera_drag') {
        if (context.perception.visionReady !== true || typeof context.perception.visual !== 'string' || !context.perception.visual.trim()) return false;
        if (!Number.isFinite(action.dx) || !Number.isFinite(action.dy) ||
            Math.abs(action.dx) > 0.5 || Math.abs(action.dy) > 0.5 ||
            Math.hypot(action.dx, action.dy) > 0.5 ||
            !Number.isInteger(action.durationMs) || action.durationMs < 100 || action.durationMs > 350) return false;
      }
      if (!touchActions || typeof touchActions.compile !== 'function') return false;
      try {
        const compiled = touchActions.compile(action, getCalibration());
        return compiled.accepted === true;
      } catch (_) {
        return false;
      }
    };

    const agent = agentCore.createGameAgent({
      observe, perceive, plan, execute, validateAction,
      validateCompletion: async context => {
        if (typeof provider.verifyGoalCompletion !== 'function') return false;
        const verified=await provider.verifyGoalCompletion({ goal: currentGoal, ...context }) === true;
        if(verified){
          taskCompletionVerified=true;
          addTaskEvidence({
            type:'completion_verified',source:'provider_completion_verifier',
            capturedAtMs:context.observation?.frameCapturedAtMs,
            summary:'اجتاز الهدف تحقق الإكمال المستقل؛ لا يُسجل الاكتمال من تغير المشهد وحده.'
          });
        }
        return verified;
      },
      verifyAction, onStateChange, maxActionsPerSession, maxActionDurationMs: 1000
    });

    return {
      start: () => {
        if (!currentGoal) throw new Error('اكتب هدف جلسة واضحاً قبل تشغيل وكيل Genshin');
        return agent.start();
      },
      pause: () => {
        const paused=agent.pause();
        if(paused){
          pausedAtMonotonicMs=Number(provider.getMonotonicTimeMs?.());
          if(!Number.isFinite(pausedAtMonotonicMs)||pausedAtMonotonicMs<0)pausedAtMonotonicMs=null;
          try{onInputDisarm();}catch(_){}
        }
        return paused;
      },
      resume: () => {
        if(agent.getStatus().state!==agentCore.STATES.PAUSED)return false;
        const frame=provider.getLatestFrameDataUrl();
        const capturedAt=Number(provider.getLatestFrameCapturedAtMs?.());
        const nowMonotonicMs=Number(provider.getMonotonicTimeMs?.());
        const frameAgeMs=nowMonotonicMs-capturedAt;
        if(!isInputArmed()||!Number.isFinite(pausedAtMonotonicMs)||
           !Number.isFinite(nowMonotonicMs)||nowMonotonicMs<0||
           !Number.isFinite(capturedAt)||capturedAt<=pausedAtMonotonicMs||
           typeof frame!=='string'||!frame.startsWith('data:image/')||frame.length<=20||
           !Number.isFinite(frameAgeMs)||frameAgeMs<0||frameAgeMs>1500){
          lastActionFeedback={status:'resume_requires_fresh_frame_and_manual_arm',
            detail:'لا يمكن الاستئناف: فعّل التحكم يدوياً بعد الإيقاف المؤقت وانتظر إطار شاشة جديداً وحديثاً.'};
          return false;
        }
        pausedAtMonotonicMs=null;
        return agent.resume();
      },
      stop: () => agent.stop(),
      getStatus: () => agent.getStatus(),
      setGoal: nextGoal => {
        if (agent.getStatus().state !== agentCore.STATES.STOPPED) {
          throw new Error('لا يمكن تغيير هدف الجلسة أثناء تشغيل الوكيل');
        }
        if (typeof nextGoal !== 'string' || !nextGoal.trim() || nextGoal.trim().length > 240) {
          throw new TypeError('هدف الجلسة يجب أن يكون نصاً واضحاً لا يتجاوز 240 حرفاً');
        }
        const normalizedGoal=nextGoal.trim();
        if(normalizedGoal!==currentGoal){
          visitedMapCandidateIds.clear();
          latestMapCandidateIds=new Set();
          taskEvidence.length=0;
          recentSessionContext.length=0;
          lastTaskProgressText='';
          lastTaskProgressSignal={status:'unknown',verified:false,reason:'تغير الهدف؛ يلزم فحص جديد للمشهد.'};
          taskSteps=[];
          taskSuggestionRequestId++;
          suggestedTaskSteps=[];
          taskCompletionVerified=false;
        }
        currentGoal = normalizedGoal;
        emitTaskProgress();
        return true;
      },
      getGoal: () => currentGoal,
      getSessionMemory,
      getTaskProgress,
      suggestTaskSteps,
      approveSuggestedTaskSteps,
      setTaskSteps,
      confirmTaskStep,
      verifyTaskStep,
      exportSessionCheckpoint,
      restoreSessionCheckpoint,
      confirmMapCandidateVisited,
      getAdapter: () => Object.freeze({ observe, perceive, plan, validateAction, verifyAction, execute,
        getLastActionFeedback: () => ({ ...lastActionFeedback }), getGoal: () => currentGoal,
        getTaskProgress })
    };
  }

  return { createGameMindAgentRuntime, parseTraversalVisionAssessment, parseCombatVisionAssessment, assessTraversalTemporalConsensus, assessCharacterFacingTemporalConsensus, assessTraversalSafetyPolicy, classifyTraversalMovementState, assessMinimapIdentity, parsePlan, parseTaskStepSuggestions, classifyOcrSceneState, classifyCombatUiState, classifyCombatActionGate, classifyCombatStatusSignals, assessEnemyCombatState, classifyCombatWaveSignal, summarizeEnemyCombatSequence, assessCombatCompletionEvidence, analyzeCalibratedHealthBars, matchCombatControlLabels, analyzeCombatControlSequence, captureCombatControlSequence, classifyTaskProgressChange, hasExplicitGoalCompletionEvidence, extractVisibleAccessibilityText };
});

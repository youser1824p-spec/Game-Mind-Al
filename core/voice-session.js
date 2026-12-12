'use strict';
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.GameMindVoiceSession=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
const STATE=Object.freeze({IDLE:'idle',STARTING:'starting',RECORDING:'recording',TRANSCRIPT_PENDING:'transcript_pending',READY:'ready',CONFIRMING:'confirming',SPEAKING:'speaking',ERROR:'error'});
const MAX_TRANSCRIPT_CHARS=1200;
function createVoiceSession({onEvent=()=>{},captureStart=()=>{},captureStop=()=>{},captureCancel=()=>{},submitConfirmedText=()=>{},speakExplicitly=()=>{},stopSpeech=()=>{}}={}){
 let state=STATE.IDLE,permissionGranted=false,transcript='',lastError=null,generation=0;
 let pendingStartToken=null,pendingStartDisposition=null;
 function emit(event,extra={}){onEvent({event,state,...extra});}
 function snapshot(){return Object.freeze({state,permissionGranted,transcript,lastError});}
 function requirePermission(){if(!permissionGranted)throw new Error('إذن الميكروفون غير ممنوح');}
 async function grantPermission(granted){
  permissionGranted=granted===true;
  if(!permissionGranted){
   generation++;
   const previous=state;
   if(previous===STATE.STARTING){
    // Wait for native startup to settle, then stop that late recorder exactly once.
    pendingStartDisposition='stop-requested';
    transcript='';state=STATE.IDLE;emit('capture-cancelled',{reason:'permission-revoked'});
   }
   else if(previous===STATE.RECORDING||previous===STATE.TRANSCRIPT_PENDING){
    try{await captureCancel();}finally{transcript='';state=STATE.IDLE;emit('capture-cancelled',{reason:'permission-revoked'});}
   }
   else if(previous===STATE.READY||previous===STATE.CONFIRMING){transcript='';state=STATE.IDLE;emit('transcript-discarded',{reason:'permission-revoked'});}
  }
  emit('permission',{granted:permissionGranted});return snapshot();
 }
 async function pressToTalk(){
  requirePermission();
  if(pendingStartToken!==null||(state!==STATE.IDLE&&state!==STATE.READY))throw new Error('جلسة الصوت مشغولة');
  const token=++generation;
  pendingStartToken=token;pendingStartDisposition=null;
  transcript='';lastError=null;state=STATE.STARTING;emit('capture-starting');
  try{await captureStart();}
  catch(error){
   if(pendingStartToken===token){pendingStartToken=null;pendingStartDisposition=null;}
   if(token===generation){state=STATE.ERROR;lastError=String(error&&error.message||error);emit('capture-error',{message:lastError});}
   throw error;
  }
  if(token!==generation||!permissionGranted){
   const disposition=pendingStartToken===token?pendingStartDisposition:null;
   if(pendingStartToken===token){pendingStartToken=null;pendingStartDisposition=null;}
   try{
    if(disposition==='stop-requested')await captureStop();
    else if(disposition!=='cancel-issued')await captureCancel();
   }finally{if(token===generation){state=STATE.IDLE;emit('capture-cancelled',{reason:'stale-start'});}}
   if(!permissionGranted)throw new Error('سُحب إذن Android للميكروفون أو أُلغي طلب التسجيل');
   return snapshot();
  }
  pendingStartToken=null;pendingStartDisposition=null;
  state=STATE.RECORDING;emit('capture-started');return snapshot();
 }
 async function release(){
  if(state!==STATE.RECORDING)return snapshot();
  const token=generation;
  // Native ASR emits its transcript only after captureStop has returned to
  // Android and local recognition has completed. Enter the pending state
  // before awaiting that operation so the transcript event is accepted.
  state=STATE.TRANSCRIPT_PENDING;emit('capture-stopping');
  try{await captureStop();if(token!==generation)return snapshot();emit('capture-stopped');return snapshot();}
  catch(error){if(token===generation){state=STATE.ERROR;lastError=String(error&&error.message||error);emit('capture-error',{message:lastError});}throw error;}
 }
 function markTranscriptPending(){
  if(state===STATE.RECORDING){state=STATE.TRANSCRIPT_PENDING;emit('capture-stopping',{source:'native'});}
  return snapshot();
 }
 function receiveTranscript(value){
  if(state!==STATE.TRANSCRIPT_PENDING)throw new Error('لا توجد جلسة تسجيل تنتظر النص');
  if(typeof value!=='string'||!value.trim()||value.length>MAX_TRANSCRIPT_CHARS)throw new Error('النص المستخرج فارغ أو يتجاوز الحد المسموح');
  transcript=value.trim();state=STATE.READY;emit('transcript-ready',{length:transcript.length});return snapshot();
 }
 function setReviewedTranscript(value){
  if(state!==STATE.READY)throw new Error('لا يوجد نص جاهز للمراجعة');
  if(typeof value!=='string'||!value.trim()||value.length>MAX_TRANSCRIPT_CHARS)throw new Error('النص المعدل فارغ أو يتجاوز الحد المسموح');
  transcript=value.trim();emit('transcript-edited',{length:transcript.length});return snapshot();
 }
 async function confirmTranscript(confirmed){
  requirePermission();
  if(state!==STATE.READY||confirmed!==true)throw new Error('يجب تأكيد النص قبل إرساله');
  const token=generation,approvedText=transcript;
  state=STATE.CONFIRMING;emit('transcript-confirming');
  try{await submitConfirmedText(approvedText);if(token!==generation)return snapshot();transcript='';state=STATE.IDLE;emit('transcript-confirmed');return snapshot();}
  catch(error){if(token===generation){state=STATE.READY;lastError=String(error&&error.message||error);emit('transcript-submit-error',{message:lastError});}throw error;}
 }
 async function speak(text){
  if(typeof text!=='string'||!text.trim()||text.length>MAX_TRANSCRIPT_CHARS)throw new Error('نص النطق فارغ أو طويل جداً');
  if(state!==STATE.IDLE&&state!==STATE.READY)throw new Error('لا يمكن بدء النطق أثناء نشاط الصوت');
  const token=++generation;
  state=STATE.SPEAKING;emit('speech-started');
  try{await speakExplicitly(text.trim());if(token!==generation)return snapshot();state=STATE.IDLE;emit('speech-finished');return snapshot();}
  catch(error){if(token===generation){state=STATE.ERROR;lastError=String(error&&error.message||error);emit('speech-error',{message:lastError});}throw error;}
 }
 async function cancel(){
  const previous=state;
  generation++;
  if(previous===STATE.STARTING){
   pendingStartDisposition='cancel-issued';
   try{await captureCancel();}catch(_){}
  }
  else if(previous===STATE.RECORDING||previous===STATE.TRANSCRIPT_PENDING){
   try{await captureCancel();}catch(_){}
  }
  if(previous===STATE.SPEAKING){try{await stopSpeech();}catch(_){}}
  transcript='';state=STATE.IDLE;emit('stopped',{cancelled:true});return snapshot();
 }
 async function stop(){
  const previous=state;
  generation++;
  if(previous===STATE.STARTING)pendingStartDisposition='stop-requested';
  if(previous===STATE.RECORDING){try{await captureStop();}catch(_){}}
  if(previous===STATE.SPEAKING){try{await stopSpeech();}catch(_){}}
  transcript='';state=STATE.IDLE;emit('stopped');return snapshot();
 }
 return Object.freeze({snapshot,grantPermission,pressToTalk,release,markTranscriptPending,receiveTranscript,setReviewedTranscript,confirmTranscript,speak,stop,cancel,STATE});
}
return {createVoiceSession,STATE,MAX_TRANSCRIPT_CHARS};
});
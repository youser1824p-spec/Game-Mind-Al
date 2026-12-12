'use strict';

(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.GenshinMapViewer=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const TILE=256,BUCKET=512;
  const COLORS={waypoint:'#72d6ff',statue:'#f5d76e',chest:'#f2ad55',oculus:'#9fe870',puzzle:'#d59cff',world_quest:'#ff8f9d',hidden_area:'#8ed9c4',other:'#e5e7eb'};
  function zoomSuffix(z){return (z<0?'N':'P')+Math.abs(z);}
  function tileUrl(meta,x,y,z){
    const template=meta.cdnTileUrlTemplate||meta.tileUrlTemplate;
    if(!template)throw new Error('بيانات الخريطة لا تحتوي قالب روابط المربعات');
    return template.replace(/\{mapId\}/g,String(meta.mapId)).replace(/\{mapVersion\}/g,String(meta.mapVersion))
      .replace(/\{x\}/g,String(x)).replace(/\{y\}/g,String(y)).replace(/\{suffix\}/g,zoomSuffix(z));
  }
  function gameToWorld(meta,x,y){return {x:x+meta.origin[0],y:y+meta.origin[1]};}
  function gridSize(meta,z){const s=2**z;return {cols:Math.floor(meta.totalSize[0]*s/TILE),rows:Math.floor(meta.totalSize[1]*s/TILE)};}
  function createGenshinMapViewer({canvas,onMarkerSelect=()=>{},onStatus=()=>{}}){
    if(!canvas||!canvas.getContext)throw new Error('عنصر لوحة الخريطة غير متاح');
    const ctx=canvas.getContext('2d');
    if(!ctx)throw new Error('تعذر إنشاء سياق رسم الخريطة');
    let meta=null,slug='',markers=[],markerStatuses={},highlightedMarkerIds=new Set(),zoom=-3,cx=0,cy=0,raf=0,destroyed=false;
    const images=new Map(),pointers=new Map(),pointerStarts=new Map(),buckets=new Map();
    let lastPinch=0,lastMid=null;
    function key(x,y){return Math.floor(x/BUCKET)+','+Math.floor(y/BUCKET);}
    function nearby(wx,wy,radius){
      const out=[],x0=Math.floor((wx-radius)/BUCKET),x1=Math.floor((wx+radius)/BUCKET);
      const y0=Math.floor((wy-radius)/BUCKET),y1=Math.floor((wy+radius)/BUCKET);
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){const list=buckets.get(x+','+y);if(list)out.push(...list);}
      return out;
    }
    function size(){const r=canvas.getBoundingClientRect();return {w:Math.max(1,r.width),h:Math.max(1,r.height)};}
    function resize(){
      const s=size(),dpr=Math.min(2,window.devicePixelRatio||1);
      canvas.width=Math.round(s.w*dpr);canvas.height=Math.round(s.h*dpr);
      ctx.setTransform(dpr,0,0,dpr,0,0);draw();
    }
    function clamp(){
      if(!meta)return;
      const s=size(),scale=2**zoom,halfW=s.w/2/scale,halfH=s.h/2/scale;
      const w=meta.totalSize[0],h=meta.totalSize[1];
      cx=w>=halfW*2?Math.max(halfW,Math.min(w-halfW,cx)):w/2;
      cy=h>=halfH*2?Math.max(halfH,Math.min(h-halfH,cy)):h/2;
    }
    function screen(wx,wy){const s=size(),scale=2**zoom;return {x:(wx-cx)*scale+s.w/2,y:(wy-cy)*scale+s.h/2};}
    function queue(){if(raf||destroyed)return;raf=requestAnimationFrame(()=>{raf=0;draw();});}
    function imageFor(url){
      if(images.has(url))return images.get(url);
      const img=new Image();img.decoding='async';
      const entry={img,ready:false,failed:false};
      img.onload=()=>{entry.ready=true;queue();};
      img.onerror=()=>{entry.failed=true;onStatus('بعض مربعات الخريطة لم تُحمّل؛ تحقق من اتصال الإنترنت أو توفر المربعات.');};
      img.src=url;images.set(url,entry);
      if(images.size>180){const first=images.keys().next().value;if(first)images.delete(first);}
      return entry;
    }
    function drawTiles(s){
      const z=Math.max(meta.minZoom,Math.min(meta.maxZoom,Math.round(zoom)));
      const worldTile=TILE/(2**z),grid=gridSize(meta,z);
      const halfW=s.w/2/(2**zoom),halfH=s.h/2/(2**zoom);
      const x0=Math.max(0,Math.floor((cx-halfW)/worldTile)),x1=Math.min(grid.cols-1,Math.floor((cx+halfW)/worldTile));
      const y0=Math.max(0,Math.floor((cy-halfH)/worldTile)),y1=Math.min(grid.rows-1,Math.floor((cy+halfH)/worldTile));
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
        const p=screen(x*worldTile,y*worldTile),w=worldTile*(2**zoom),entry=imageFor(tileUrl(meta,x,y,z));
        if(entry.ready)ctx.drawImage(entry.img,p.x,p.y,w+1,w+1);
        else if(!entry.failed){ctx.fillStyle='#27332c';ctx.fillRect(p.x,p.y,w+1,w+1);}
      }
    }
    function drawMarkers(s){
      const scale=2**zoom,halfW=s.w/2/scale,halfH=s.h/2/scale;
      const left=cx-halfW-30/scale,right=cx+halfW+30/scale,top=cy-halfH-30/scale,bottom=cy+halfH+30/scale;
      const x0=Math.floor(left/BUCKET),x1=Math.floor(right/BUCKET);
      const y0=Math.floor(top/BUCKET),y1=Math.floor(bottom/BUCKET);
      for(let by=y0;by<=y1;by++)for(let bx=x0;bx<=x1;bx++)for(const marker of (buckets.get(bx+','+by)||[])){
        const p=gameToWorld(meta,marker.x,marker.y);
        if(p.x<left||p.x>right||p.y<top||p.y>bottom)continue;
        const q=screen(p.x,p.y),radius=Math.max(2.5,Math.min(7,3.5+zoom));
        ctx.beginPath();ctx.arc(q.x,q.y,radius,0,Math.PI*2);
        const state=markerStatuses[marker.id]||'pending';
        ctx.fillStyle=state==='done'?'#55d68b':state==='skipped'?'#8b9290':(COLORS[marker.type]||COLORS.other);ctx.fill();
        ctx.lineWidth=state==='done'?2.5:1;ctx.strokeStyle=state==='done'?'#f4fff7':'#17211b';ctx.stroke();
        if(highlightedMarkerIds.has(marker.id)){
          ctx.beginPath();ctx.arc(q.x,q.y,radius+5,0,Math.PI*2);
          ctx.strokeStyle='#ffe082';ctx.lineWidth=2.5;ctx.stroke();
          ctx.beginPath();ctx.arc(q.x,q.y,radius+9,0,Math.PI*2);
          ctx.strokeStyle='rgba(255,224,130,.55)';ctx.lineWidth=1.5;ctx.stroke();
        }
        if(state==='skipped'){
          ctx.beginPath();ctx.moveTo(q.x-radius*.65,q.y-radius*.65);ctx.lineTo(q.x+radius*.65,q.y+radius*.65);
          ctx.moveTo(q.x+radius*.65,q.y-radius*.65);ctx.lineTo(q.x-radius*.65,q.y+radius*.65);
          ctx.strokeStyle='#26302b';ctx.lineWidth=1.5;ctx.stroke();
        }
      }
    }
    function draw(){
      if(destroyed)return;
      const s=size();ctx.clearRect(0,0,s.w,s.h);ctx.fillStyle='#1b2720';ctx.fillRect(0,0,s.w,s.h);
      if(!meta){ctx.fillStyle='#e7eee8';ctx.font='14px system-ui';ctx.textAlign='center';ctx.fillText('حمّل بيانات meta.json ثم افتح الخريطة',s.w/2,s.h/2);return;}
      drawTiles(s);drawMarkers(s);
      ctx.fillStyle='#f2f5f1';ctx.font='12px system-ui';ctx.textAlign='left';
      ctx.fillText('المواقع المستوردة: '+markers.length+' · التكبير: '+zoom.toFixed(1),10,s.h-12);
    }
    function setMeta(next,selectedSlug){
      if(!next||!Array.isArray(next.origin)||next.origin.length!==2||!Array.isArray(next.totalSize)||next.totalSize.length!==2||
        !Number.isFinite(next.mapId)||typeof next.mapVersion!=='string'||!Number.isFinite(next.minZoom)||!Number.isFinite(next.maxZoom)||
        next.totalSize.some(v=>!Number.isFinite(v)||v<=0)||next.origin.some(v=>!Number.isFinite(v)))throw new Error('ملف meta.json لا يحتوي بيانات خريطة مكتملة');
      meta=next;slug=selectedSlug||'';zoom=meta.minZoom;cx=meta.totalSize[0]/2;cy=meta.totalSize[1]/2;
      images.clear();clamp();queue();
    }
    function setMarkerStatuses(statuses){markerStatuses={...markerStatuses,...(statuses||{})};queue();return Object.keys(markerStatuses).length;}
    function setMarkerStatus(markerId,status){if(!['pending','done','skipped'].includes(status))throw new TypeError('حالة العلامة غير صالحة');markerStatuses[markerId]=status;queue();return status;}
    function setMarkers(rows){
      const prefix=slug+':';markers=(rows||[]).filter(m=>m&&typeof m.id==='string'&&m.id.startsWith(prefix)&&Number.isFinite(m.x)&&Number.isFinite(m.y));
      buckets.clear();
      for(const marker of markers){const p=gameToWorld(meta,marker.x,marker.y),k=key(p.x,p.y);if(!buckets.has(k))buckets.set(k,[]);buckets.get(k).push(marker);}
      queue();return markers.length;
    }
    function zoomBy(delta,anchor){
      if(!meta)return;
      const s=size(),px=anchor?.x??s.w/2,py=anchor?.y??s.h/2,old=2**zoom;
      const wx=cx+(px-s.w/2)/old,wy=cy+(py-s.h/2)/old;
      zoom=Math.max(meta.minZoom,Math.min(meta.maxZoom,zoom+delta));
      const next=2**zoom;cx=wx-(px-s.w/2)/next;cy=wy-(py-s.h/2)/next;clamp();queue();
    }
    function reset(){if(!meta)return;zoom=meta.minZoom;cx=meta.totalSize[0]/2;cy=meta.totalSize[1]/2;clamp();queue();}
    function pointerDown(e){
      canvas.setPointerCapture(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      pointerStarts.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if(pointers.size===2){const a=[...pointers.values()];lastPinch=Math.hypot(a[0].x-a[1].x,a[0].y-a[1].y);lastMid={x:(a[0].x+a[1].x)/2,y:(a[0].y+a[1].y)/2};}
    }
    function pointerMove(e){
      if(!pointers.has(e.pointerId))return;
      const prev=pointers.get(e.pointerId),next={x:e.clientX,y:e.clientY};pointers.set(e.pointerId,next);
      if(pointers.size===1){const scale=2**zoom;cx-=(next.x-prev.x)/scale;cy-=(next.y-prev.y)/scale;clamp();queue();}
      else if(pointers.size===2){
        const a=[...pointers.values()],distance=Math.hypot(a[0].x-a[1].x,a[0].y-a[1].y),mid={x:(a[0].x+a[1].x)/2,y:(a[0].y+a[1].y)/2};
        const rect=canvas.getBoundingClientRect();
        if(lastMid){const scale=2**zoom;cx-=(mid.x-lastMid.x)/scale;cy-=(mid.y-lastMid.y)/scale;}
        if(lastPinch>0&&distance>0)zoomBy(Math.log2(distance/lastPinch),{x:mid.x-rect.left,y:mid.y-rect.top});
        lastPinch=distance;lastMid=mid;clamp();queue();
      }
    }
    function pointerUp(e){
      const wasTap=pointers.size===1,start=pointerStarts.get(e.pointerId);
      const moved=!!start&&Math.hypot(e.clientX-start.x,e.clientY-start.y)>8;
      pointers.delete(e.pointerId);pointerStarts.delete(e.pointerId);
      if(pointers.size<2){lastPinch=0;lastMid=null;}
      if(wasTap&&!moved&&meta){
        const r=canvas.getBoundingClientRect(),sx=e.clientX-r.left,sy=e.clientY-r.top,s=size(),scale=2**zoom;
        const wx=cx+(sx-s.w/2)/scale,wy=cy+(sy-s.h/2)/scale;
        let best=null,bestD=13**2;
        for(const marker of nearby(wx,wy,15/scale)){
          const p=gameToWorld(meta,marker.x,marker.y),q=screen(p.x,p.y),d=(q.x-sx)**2+(q.y-sy)**2;
          if(d<bestD){best=marker;bestD=d;}
        }
        onMarkerSelect(best);
      }
    }
    function wheel(e){e.preventDefault();const r=canvas.getBoundingClientRect();zoomBy(-e.deltaY/500,{x:e.clientX-r.left,y:e.clientY-r.top});}
    canvas.addEventListener('pointerdown',pointerDown);canvas.addEventListener('pointermove',pointerMove);
    canvas.addEventListener('pointerup',pointerUp);canvas.addEventListener('pointercancel',pointerUp);
    canvas.addEventListener('wheel',wheel,{passive:false});
    const observer=typeof ResizeObserver!=='undefined'?new ResizeObserver(resize):null;observer?.observe(canvas);resize();
    return Object.freeze({setMeta,setMarkers,setMarkerStatuses,setMarkerStatus,setHighlightedMarkers(ids){highlightedMarkerIds=new Set(Array.isArray(ids)?ids.filter(id=>typeof id==='string'):[]);queue();return highlightedMarkerIds.size;},zoomIn:()=>zoomBy(.5),zoomOut:()=>zoomBy(-.5),reset,draw,destroy(){
      destroyed=true;if(raf)cancelAnimationFrame(raf);observer?.disconnect();
      canvas.removeEventListener('pointerdown',pointerDown);canvas.removeEventListener('pointermove',pointerMove);
      canvas.removeEventListener('pointerup',pointerUp);canvas.removeEventListener('pointercancel',pointerUp);canvas.removeEventListener('wheel',wheel);
    }});
  }
  return Object.freeze({zoomSuffix,tileUrl,gameToWorld,gridSize,createGenshinMapViewer});
});

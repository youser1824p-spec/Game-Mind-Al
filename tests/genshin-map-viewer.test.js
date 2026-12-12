'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const viewer=require('../core/genshin-map-viewer');

const meta={
  mapId:2,mapVersion:'test-version',origin:[24207,16411],totalSize:[36864,32768],
  minZoom:-4,maxZoom:0,
  cdnTileUrlTemplate:'https://tiles.example/map/{mapId}/{mapVersion}/{x}_{y}_{suffix}.webp'
};

test('maps game coordinates to source canvas pixels using origin',()=>{
  assert.deepEqual(viewer.gameToWorld(meta,-7318.5,-5640.6),{x:16888.5,y:10770.4});
});

test('builds official tile URLs with negative and zero zoom suffixes',()=>{
  assert.equal(viewer.tileUrl(meta,23,8,-2),'https://tiles.example/map/2/test-version/23_8_N2.webp');
  assert.equal(viewer.tileUrl(meta,0,1,0),'https://tiles.example/map/2/test-version/0_1_P0.webp');
});

test('calculates official tile grid dimensions at each zoom',()=>{
  assert.deepEqual(viewer.gridSize(meta,-4),{cols:9,rows:8});
  assert.deepEqual(viewer.gridSize(meta,-3),{cols:18,rows:16});
  assert.deepEqual(viewer.gridSize(meta,0),{cols:144,rows:128});
});

test('rejects missing tile URL template',()=>{
  assert.throws(()=>viewer.tileUrl({mapId:2,mapVersion:'v'},0,0,0),/قالب روابط/);
});

import {describe, expect, it} from 'vitest';
import {sampleConfig} from '../src/samples';
import {ASPECTS, DEFAULT_ADVANCED, MAX_ROUTE_KM, normalizeAdvanced, durationFrames, type LngLat} from '../src/video/config';
import {makeTrack, parseFit, limitTrackPoints, trackAt} from '../src/shared/track';
import {validateVideoConfig} from '../server/validate';
import {checkRoute, overlapMeters} from '../src/shared/health';
import {baseLabelLayers} from '../src/video/mapStyle';
import {THEMES} from '../src/video/themes';
import {getTimeline} from '../src/video/timeline';

const fitFixture = (le: boolean, compressed = false) => {
 const bytes = new Uint8Array(12 + 15 + 13 + (compressed ? 9 : 13));
 const v = new DataView(bytes.buffer);
 v.setUint8(0,12); v.setUint32(4,bytes.length-12,true); bytes.set([46,70,73,84],8);
 let p=12;bytes.set([0x40,0,le?0:1],p);p+=3;v.setUint16(p,20,le);p+=2;bytes[p++]=3;
 bytes.set([253,4,0x86,0,4,0x85,1,4,0x85],p);p+=9;
 for(let i=0;i<2;i++){
  bytes[p++]=i&&compressed?0x81:0;
  if(!i||!compressed){v.setUint32(p,100+i,le);p+=4;}
  v.setInt32(p,Math.round((30+i*.01)*2147483648/180),le);p+=4;
  v.setInt32(p,Math.round(104*2147483648/180),le);p+=4;
 }
 return bytes.buffer;
};

describe('advanced settings',()=>{
 it('old config and bounds',()=>{
  expect(normalizeAdvanced()).toEqual(DEFAULT_ADVANCED);
  const a=normalizeAdvanced({cameraPitch:99,labelSize:.01,cardSeconds:99,resolution:2,satellite:true,headStyle:'invalid'});
  expect(a.cameraPitch).toBe(65);expect(a.labelSize).toBe(.7);expect(a.cardSeconds).toBe(12);expect(a.satellite).toBe(false);expect(a.headStyle).toBe('auto');
  expect(normalizeAdvanced({headStyle:'bike'}).headStyle).toBe('bike');
  expect(normalizeAdvanced({headStyle:'dot'}).headStyle).toBe('dot');
  expect(normalizeAdvanced({satellite:true,satelliteUrl:'https://example.org/{z}/{x}/{y}.jpg',satelliteCredit:'Imagery'}).satellite).toBe(true);
 });
 it('server accepts long routes and 4K without changing fps',()=>{
  const c=sampleConfig('chengdu');const advanced={...DEFAULT_ADVANCED,resolution:2 as const,cameraZoom:-2};
  const v=validateVideoConfig({...c,advanced,route:{...c.route,distanceMeters:200000},durationS:60,fps:60});
  expect(v.advanced?.resolution).toBe(2);expect(durationFrames(v)).toBe(3600);expect(ASPECTS['16:9'].width*2).toBe(3840);
  expect(()=>validateVideoConfig({...c,route:{...c.route,distanceMeters:(MAX_ROUTE_KM+1)*1000}})).toThrow();
 });
 it('label density and size change style expressions',()=>{
  const t=Object.values(THEMES)[0];const a=baseLabelLayers(t,true,DEFAULT_ADVANCED),b=baseLabelLayers(t,true,{...DEFAULT_ADVANCED,labelSize:1.5,labelDensity:2});
  expect(b[0].minzoom).toBeLessThan(a[0].minzoom!);expect(b[0]).not.toEqual(a[0]);
 });
 it('camera controls update cached timeline',()=>{
  const c=sampleConfig('chengdu');const f=120;const a=getTimeline(c).getFrameState(f),b=getTimeline({...c,advanced:{...DEFAULT_ADVANCED,cameraPitch:0,cameraZoom:-2}}).getFrameState(f);
  expect(b.camera.pitch).toBe(0);expect(b.camera.zoom).toBeLessThan(a.camera.zoom);
 });
});
describe('import GPS',()=>{
 for(const le of [true,false]) for(const compressed of [true,false]) it(`FIT endian ${le} compressed ${compressed}`,()=>{
  const pts=parseFit(fitFixture(le,compressed));expect(pts).toHaveLength(2);expect(pts[0][0]).toBeCloseTo(104,5);expect(pts[1][1]).toBeCloseTo(30.01,5);expect(makeTrack(pts,'FIT').distanceMeters).toBeGreaterThan(1100);
 });
 it('malformed FIT is rejected',()=>expect(()=>parseFit(new ArrayBuffer(4))).toThrow());
 it('500km safety guard and distance locations',()=>{
  const pts:LngLat[]=[[104,30],[104,31],[104,32]];expect(makeTrack(pts,'GPX').distanceMeters).toBeGreaterThan(200000);expect(trackAt(pts,50)).toEqual(pts[1]);
  expect(()=>makeTrack([[104,30],[104,40]],'GPX')).toThrow();expect(limitTrackPoints(pts,2)).toEqual([pts[0],pts[2]]);
  expect(checkRoute({coordinates:pts,distanceMeters:222000,durationS:90,landmarks:[]}).filter(i=>i.level==='error')).toEqual([]);
  expect(overlapMeters([[104,30],[104.01,30],[104,30]])).toBeGreaterThan(300);
 });
});

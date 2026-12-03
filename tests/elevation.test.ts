import {describe, expect, it} from 'vitest';
import {elevationProfile, makeTrack, parseFitTrack} from '../src/shared/track';
import {normalizeAdvanced, validElevationProfile} from '../src/video/config';
import {validateVideoConfig} from '../server/validate';
import {sampleConfig} from '../src/samples';
import {getTimeline} from '../src/video/timeline';

// FIT record: GPS, altitude (field 2) and enhanced altitude (field 78).
const fixture=(le:boolean, enhanced:boolean)=>{
 const a=new Uint8Array(12+18+15),v=new DataView(a.buffer);a[0]=12;v.setUint32(4,a.length-12,true);a.set([46,70,73,84],8);
 let p=12;a.set([64,0,le?0:1],p);p+=3;v.setUint16(p,20,le);p+=2;a[p++]=4;a.set([0,4,133,1,4,133,2,2,132,78,4,134],p);p+=12;a[p++]=0;v.setInt32(p,Math.round(30*2147483648/180),le);p+=4;v.setInt32(p,Math.round(104*2147483648/180),le);p+=4;v.setUint16(p,3000,le);p+=2;v.setUint32(p,enhanced?3500:0xffffffff,le);return a.buffer;
};
describe('elevation route display',()=>{
 const ds=Array.from({length:21},(_,i)=>i*100),h=ds.map(d=>100+(d<=1000?d:2000-d)*.05);
 it('detects sustained climb, excludes descent',()=>{const p=elevationProfile(ds,h)!;expect(p.ascentMeters).toBe(50);expect(p.climbs).toEqual([[0,.5]]);});
 it('does not fabricate missing data',()=>{expect(elevationProfile(ds,ds.map(()=>null))).toBeUndefined();expect(elevationProfile(ds,h.map((x,i)=>i>2&&i<12?null:x))).toBeUndefined();expect(elevationProfile(ds,ds.map((_,i)=>100+i%2))?.ascentMeters).toBe(0);});
 for(const le of [true,false])for(const enhanced of [true,false])it(`FIT altitude ${le} ${enhanced}`,()=>{expect(parseFitTrack(fixture(le,enhanced))[0].elevation).toBe(enhanced?200:100);});
 it('preserves metadata in validated render configuration',()=>{const c=sampleConfig('chengdu'),elevation=elevationProfile(ds,h)!;expect(validateVideoConfig({...c,route:{...c.route,elevation}}).route.elevation).toEqual(elevation);expect(()=>validateVideoConfig({...c,route:{...c.route,elevation:{ascentMeters:0,climbs:[[.5,.1]]}}})).toThrow();expect(validElevationProfile({ascentMeters:0,climbs:[]})).toBe(true);});
 it('clips colored route to current travel progress and respects toggle',()=>{const c=sampleConfig('chengdu'),route={...c.route,elevation:{ascentMeters:300,climbs:[[.2,.5] as [number,number]]}},tl=getTimeline({...c,route});expect(tl.getFrameState(0).climbTrace.features.length).toBe(0);expect(tl.getFrameState(tl.DURATION_FRAMES-1).climbTrace.features.length).toBe(1);expect(getTimeline({...c,route,advanced:{...normalizeAdvanced(),climbColors:false}}).getFrameState(tl.DURATION_FRAMES-1).climbTrace.features.length).toBe(0);});
 it('bounds compact panel and retains original imported geometry',()=>{expect(normalizeAdvanced({dashboardScale:3}).dashboardScale).toBe(1);expect(normalizeAdvanced({dashboardScale:0}).dashboardScale).toBe(.55);const coords:[number,number][]=ds.map(d=>[104,30+d/111195]);expect(makeTrack(coords,'FIT',h).coordinates).toEqual(coords);});
});

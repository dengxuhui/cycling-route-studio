import {describe, expect, it} from 'vitest';
import {coordinatePlace, photonPlaces} from '../server/photon';
describe('keyless search',()=>{
 it('accepts WGS84 coordinates without converting',()=>expect(coordinatePlace('103.55,30.62')?.lngLat).toEqual([103.55,30.62]));
 it('rejects invalid coordinates',()=>expect(()=>coordinatePlace('181,30')).toThrow());
 it('returns null for a place name',()=>expect(coordinatePlace('大邑县')).toBeNull());
 it('preserves Chinese names and WGS84',()=>expect(photonPlaces([{geometry:{type:'Point',coordinates:[103.55,30.62]},properties:{name:'大邑县',osm_type:'N',osm_id:12,city:'成都'}}])[0]).toMatchObject({name:'大邑县',lngLat:[103.55,30.62],cityName:'成都'}));
 it('filters invalid geometry and deduplicates',()=>{const x={geometry:{type:'Point',coordinates:[103,30]},properties:{name:'test'}};expect(photonPlaces([x,x,null,{geometry:{type:'Point',coordinates:[999,30]}}])).toHaveLength(1);});
});

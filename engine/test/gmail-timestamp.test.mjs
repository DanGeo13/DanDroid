import assert from 'node:assert/strict';
import test from 'node:test';
import {load} from './_load.mjs';
test('export timestamps accept provider formats and search fallback without inventing time',async()=>{
 const {exportMessageTimestamp:stamp}=await load('src/gmail-timestamp.ts');
 const ms=Date.parse('2026-11-29T17:01:00Z');
 for(const value of [{internalDate:String(ms)},{internal_date:ms},{messageTimestamp:'2026-11-29T17:01:00Z'},{message_timestamp:'2026-11-30T04:01:00+11:00'},{messageTimestamp:ms/1000}])assert.equal(stamp(value),ms);
 assert.equal(stamp({payload:{}},{messageTimestamp:new Date(ms).toISOString()}),ms);
 assert.equal(stamp({internalDate:ms},{internalDate:ms-1000}),ms);
 for(const value of [{},{date:'2026-11-29T17:01:00Z'},{internalDate:0},{internalDate:Infinity},{messageTimestamp:'2026-02-30T01:00:00Z'},{messageTimestamp:'2026-11-29T17:01:00'},{messageTimestamp:'12'}])assert.equal(stamp(value),null);
});

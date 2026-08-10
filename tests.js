const assert = require('assert');
const D=Math.PI/180, R=180/Math.PI, RE=6371000;
function destinationPoint(lat,lon,bearingDeg,distanceM){const p1=lat*D,l1=lon*D,br=bearingDeg*D,d=distanceM/RE;const p2=Math.asin(Math.sin(p1)*Math.cos(d)+Math.cos(p1)*Math.sin(d)*Math.cos(br));const l2=l1+Math.atan2(Math.sin(br)*Math.sin(d)*Math.cos(p1),Math.cos(d)-Math.sin(p1)*Math.sin(p2));return{lat:p2*R,lon:((l2*R+540)%360)-180};}
function angularSep(aAz,aAlt,bAz,bAlt){const a1=aAlt*D,a2=bAlt*D,dAz=(aAz-bAz)*D;return Math.acos(Math.max(-1,Math.min(1,Math.sin(a1)*Math.sin(a2)+Math.cos(a1)*Math.cos(a2)*Math.cos(dAz))))*R;}
let p=destinationPoint(0,0,90,111194.9);assert(Math.abs(p.lat)<0.01);assert(Math.abs(p.lon-1)<0.01);
assert(angularSep(0,45,0,45)<1e-6);assert(Math.abs(angularSep(0,0,90,0)-90)<1e-6);
console.log('Math tests passed');

'use strict';
const {randomUUID}=require('crypto');
function overlaps(a,b,margin=2){return ['X','Y','Z'].every(axis=>a[`min${axis}`]-margin<=b[`max${axis}`]+margin&&a[`max${axis}`]+margin>=b[`min${axis}`]-margin);}
class WorkReservations{
  constructor(){this.claims=new Map();}
  reserve(actor,job){
    if(this.claims.has(actor))throw Object.assign(new Error('Actor already has a work reservation.'),{code:'TEAM_RESERVATION_CONFLICT'});
    if([...this.claims.values()].some(c=>overlaps(c.bounds,job.bounds)))throw Object.assign(new Error('Workspaces overlap an active reservation.'),{code:'TEAM_RESERVATION_CONFLICT'});
    const claim=Object.freeze({id:randomUUID(),bounds:Object.freeze({...job.bounds}),actor});this.claims.set(actor,claim);return claim;
  }
  release(actor,id){if(this.claims.get(actor)?.id!==id)return false;return this.claims.delete(actor);}
  bounds(except=null){return [...this.claims.values()].filter(c=>c.actor!==except).map(c=>({...c.bounds}));}
  clear(){this.claims.clear();}
}
module.exports={WorkReservations,overlaps};

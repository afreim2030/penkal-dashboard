export type WindowKey="yesterday"|"7d"|"30d"|"month";
export type Metric={revenue:number|null;orders:number|null;units:number|null;ticket:number|null;cancelled:number|null;cancelledRevenue:number|null;visits:number|null;conversion:number|null;investment:number|null;tacos:number|null;profit:number|null;margin:number|null;roas:number|null;acos:number|null;adsRevenue:number|null;impressions:number|null;clicks:number|null;cpc:number|null;ctr:number|null;direct:number|null;indirect:number|null};
export type Coverage={sales:number|null;performance:number|null;ads:number|null;finance:boolean|null;expected:number};
export type WindowResult={key:WindowKey;label:string;start:string;end:string;previousStart:string;previousEnd:string;current:Metric;previous:Metric;coverage:Coverage;previousCoverage:Coverage;notes:string[];skuPriorities:Priority[]};
export type Priority={id:string;level:"critical"|"warning"|"opportunity";category:string;title:string;detail:string;action:string;href:string;sku?:string|null;mlb?:string|null;score:number};
export type PriorityResult={items:Priority[];notes:string[];full:{asOf:string;physical:number|null;available:number|null;unavailable:number|null;inventories:number;physicalCount:number}|null;promotions:{asOf:string;active:number;eligible:number;unknown:number}|null};
export type Report={accountId:string;reference:string;generatedAt:string;windows:WindowResult[];priorities:PriorityResult|null;errors:string[]};

export type ActionStatus="pending"|"in_progress"|"completed"|"ignored";
export type SavedSkill={reportId:string;savedAt:string;states:Record<string,ActionStatus>};
export type SkillSnapshot=SavedSkill&{report:Report};

export type PromotionCampaign={id:string;type:string;name:string|null;status:string;start:string|null;end:string|null};
export type PromotionOffer=PromotionCampaign&{price:number|null;original:number|null;suggested:number|null;sellerPercent:number|null;meliPercent:number|null};
export type PromotionTarget={mlb:string;sku:string|null;title:string};
export type PromotionRow=PromotionTarget&{offers:PromotionOffer[]|null;checkedAt:string;error?:string};
export type PromotionState={run_id:string;catalog_at:string;started_at:string;updated_at:string;completed_at:string|null;targets:PromotionTarget[];campaigns:PromotionCampaign[]|null;rows:PromotionRow[];requests:number;error_message:string|null};

/** Coupons are checkout benefits, not regular listing price promotions. */
export function isCouponPromotion(type:string):boolean{return type.toUpperCase().includes("COUPON");}

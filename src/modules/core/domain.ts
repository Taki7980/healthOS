export type Availability = 'IN_STOCK' | 'OUT_OF_STOCK' | 'UNKNOWN';
export type SearchStatus = 'RECEIVED'|'SEARCHING'|'RESULTS_AVAILABLE'|'EXPIRED'|'CANCELLED';

export type Pharmacy = { id:string; name:string; phoneNumber:string; latitude:number; longitude:number; active:boolean; searchRadiusKm:number };
export type Medicine = { id:string; brandName:string; genericName?:string; strength?:string; normalizedName:string; active:boolean };
export type Inventory = { pharmacyId:string; medicineId:string; status:Availability; quantity?:number; lastConfirmedAt:number };
export type SearchItem = { rawInput:string; medicineId?:string };
export type Search = { id:string; customerId:string; latitude:number; longitude:number; items:SearchItem[]; status:SearchStatus; createdAt:number };
export type Reservation = { id:string; searchId:string; customerId:string; pharmacyId:string; status:'PENDING'|'CONFIRMED'|'EXPIRED'|'CANCELLED'; expiresAt:number };
export type CustomerSession = { latitude?:number; longitude?:number; pendingMedicineText?:string; lastSeen:number };

export const normalizeMedicine = (input:string) => input.toLowerCase().replace(/[^a-z0-9]/g,'');
export const distanceKm = (aLat:number,aLon:number,bLat:number,bLon:number) => {
  const r=6371, rad=(n:number)=>n*Math.PI/180, dLat=rad(bLat-aLat), dLon=rad(bLon-aLon);
  const x=Math.sin(dLat/2)**2+Math.cos(rad(aLat))*Math.cos(rad(bLat))*Math.sin(dLon/2)**2;
  return 2*r*Math.asin(Math.sqrt(x));
};

export class Store {
  pharmacies:Pharmacy[]=[]; medicines:Medicine[]=[]; inventory:Inventory[]=[]; searches:Search[]=[]; reservations:Reservation[]=[]; processedMessages=new Map<string,number>(); sessions=new Map<string,CustomerSession>();
  constructor(){
    this.pharmacies=[
      {id:'p1',name:'ABC Medical',phoneNumber:'+910000000001',latitude:22.5726,longitude:88.3639,active:true,searchRadiusKm:2},
      {id:'p2',name:'City Pharmacy',phoneNumber:'+910000000002',latitude:22.578,longitude:88.367,active:true,searchRadiusKm:2},
      {id:'p3',name:'HealthPoint Pharmacy',phoneNumber:'+910000000003',latitude:22.583,longitude:88.37,active:true,searchRadiusKm:2}
    ];
    this.medicines=['Telma 40','Ecosprin 75','Metformin 500','Paracetamol 500','Azithromycin 500','Thyronorm 50'].map((name,i)=>({id:`m${i+1}`,brandName:name,normalizedName:normalizeMedicine(name),active:true}));
    this.inventory=[['p1','m1','IN_STOCK'],['p1','m2','IN_STOCK'],['p1','m3','IN_STOCK'],['p2','m1','IN_STOCK'],['p2','m2','OUT_OF_STOCK'],['p3','m1','UNKNOWN']].map(([pharmacyId,medicineId,status])=>({pharmacyId,medicineId,status:status as Availability,lastConfirmedAt:Date.now()}));
  }
}

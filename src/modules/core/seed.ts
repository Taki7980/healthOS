import {normalizeMedicine,type Availability,type Inventory,type Medicine,type Pharmacy} from './domain.js';

// Demo catalog (Kolkata). Used by the in-memory repository, tests and `npm run db:seed`.
export const seedData = (now = Date.now()) => {
  const yearAhead = now + 365 * 86_400_000;
  const pharmacies: Pharmacy[] = [
    {id:'p1',name:'ABC Medical',phoneNumber:'+910000000001',latitude:22.5726,longitude:88.3639,active:true,searchRadiusKm:2,plan:'basic',subscriptionActiveUntil:yearAhead},
    {id:'p2',name:'City Pharmacy',phoneNumber:'+910000000002',latitude:22.578,longitude:88.367,active:true,searchRadiusKm:2,plan:'basic',subscriptionActiveUntil:yearAhead},
    {id:'p3',name:'HealthPoint Pharmacy',phoneNumber:'+910000000003',latitude:22.583,longitude:88.37,active:true,searchRadiusKm:2,plan:'basic',subscriptionActiveUntil:yearAhead},
  ];
  // Demo flags only; the prescription flag comes from the pharmacy's own catalog in production.
  const catalog: [string, string, string[], boolean][] = [
    ['Telma 40','Telmisartan',[],true],
    ['Ecosprin 75','Aspirin',[],false],
    ['Metformin 500','Metformin',['Glycomet 500'],true],
    ['Paracetamol 500','Paracetamol',['Crocin','Dolo 650','Calpol'],false],
    ['Azithromycin 500','Azithromycin',['Azithral 500','Azee 500'],true],
    ['Thyronorm 50','Levothyroxine',['Eltroxin 50'],true],
  ];
  const medicines: Medicine[] = catalog.map(([brandName,genericName,aliases,requiresPrescription],i)=>({id:`m${i+1}`,brandName,genericName,normalizedName:normalizeMedicine(brandName),aliases,active:true,requiresPrescription}));
  const stock: [string,string,Availability][] = [['p1','m1','IN_STOCK'],['p1','m2','IN_STOCK'],['p1','m3','IN_STOCK'],['p2','m1','IN_STOCK'],['p2','m2','OUT_OF_STOCK'],['p3','m1','UNKNOWN']];
  const inventory: Inventory[] = stock.map(([pharmacyId,medicineId,status])=>({pharmacyId,medicineId,status,lastConfirmedAt:now}));
  return {pharmacies,medicines,inventory};
};

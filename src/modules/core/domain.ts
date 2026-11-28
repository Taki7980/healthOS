export type Availability = 'IN_STOCK' | 'OUT_OF_STOCK' | 'UNKNOWN';
export type SearchStatus = 'RECEIVED'|'SEARCHING'|'RESULTS_AVAILABLE'|'EXPIRED'|'CANCELLED';
export type ReservationStatus = 'PENDING'|'CONFIRMED'|'EXPIRED'|'CANCELLED';

// subscriptionActiveUntil: epoch ms. Only pharmacies with a paid/trial subscription in the future appear in search (revenue lever).
export type Pharmacy = { id:string; name:string; phoneNumber:string; address?:string; latitude:number; longitude:number; active:boolean; searchRadiusKm:number; subscriptionActiveUntil?:number; plan:Plan };
// pro unlocks the REPORT command (own leads + unmet demand nearby).
export type Plan = 'basic'|'pro';
// aliases: extra names customers type (generic names, common misspellings), stored un-normalized.
export type Medicine = { id:string; brandName:string; genericName?:string; strength?:string; normalizedName:string; aliases:string[]; active:boolean; requiresPrescription:boolean };
export type Inventory = { pharmacyId:string; medicineId:string; status:Availability; quantity?:number; lastConfirmedAt:number };
export type SearchItem = { rawInput:string; medicineId?:string };
export type Search = { id:string; customerId:string; latitude:number; longitude:number; items:SearchItem[]; status:SearchStatus; createdAt:number; resultPharmacyIds:string[] };
export type Reservation = { id:string; searchId:string; customerId:string; pharmacyId:string; status:ReservationStatus; expiresAt:number; createdAt:number };
// key = customerId (`wa:<phone>` / `dial:<phone>`). lastSearchId lets "reply 1/2/3" reserve from the last result list.
// language: reply language (i18n key). pendingVoice: medicine names heard in a voice note, searched once the customer replies YES.
export type CustomerSession = { latitude?:number; longitude?:number; pendingMedicineText?:string; lastSearchId?:string; optedOut?:boolean; language?:string; pendingVoice?:string; lastSeen:number };

// One-time prescription view link. tokenHash = SHA-256 of the URL token; the image itself stays on WhatsApp's servers.
export type PrescriptionLink = { tokenHash:string; reservationId:string; mediaId:string; expiresAt:number; viewedAt?:number };

export const normalizeMedicine = (input:string) => input.toLowerCase().replace(/[^a-z0-9]/g,'');
export const distanceKm = (aLat:number,aLon:number,bLat:number,bLon:number) => {
  const r=6371, rad=(n:number)=>n*Math.PI/180, dLat=rad(bLat-aLat), dLon=rad(bLon-aLon);
  const x=Math.sin(dLat/2)**2+Math.cos(rad(aLat))*Math.cos(rad(bLat))*Math.sin(dLon/2)**2;
  return 2*r*Math.asin(Math.sqrt(x));
};

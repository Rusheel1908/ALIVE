/**
 * Hospitals a driver can register with. Moved here from frontend/src/data/hospitals.ts so the
 * server can check the choice; the app can read it from GET /api/hospitals.
 */
export type RegisteredHospital = { id: string; name: string; area: string };

export const registeredHospitals: RegisteredHospital[] = [
  { id: "st-johns", name: "St. John's Medical College Hospital", area: "Koramangala" },
  { id: "victoria", name: "Victoria Hospital", area: "Fort, KR Market" },
  { id: "bowring", name: "Bowring and Lady Curzon Hospital", area: "Shivajinagar" },
  { id: "kc-general", name: "K. C. General Hospital", area: "Malleshwaram" },
  { id: "nimhans", name: "NIMHANS", area: "Hosur Road" },
  { id: "jayadeva", name: "Sri Jayadeva Institute of Cardiovascular Sciences", area: "Jayanagar 9th Block" },
  { id: "kidwai", name: "Kidwai Memorial Institute of Oncology", area: "Dr M H Marigowda Road" },
  { id: "ramaiah", name: "M S Ramaiah Memorial Hospital", area: "New BEL Road" },
  { id: "manipal-oar", name: "Manipal Hospital, Old Airport Road", area: "HAL" },
  { id: "narayana", name: "Narayana Health City", area: "Bommasandra" },
  { id: "fortis-bg", name: "Fortis Hospital, Bannerghatta Road", area: "Bannerghatta Road" },
  { id: "apollo-bg", name: "Apollo Hospitals, Bannerghatta Road", area: "Bannerghatta Road" },
  { id: "sakra", name: "Sakra World Hospital", area: "Bellandur" },
  { id: "sagar-jayanagar", name: "Sagar Hospitals, Jayanagar", area: "Jayanagar" },
  { id: "bgs-gleneagles", name: "BGS Gleneagles Global Hospital", area: "Kengeri" },
  { id: "esi-rajajinagar", name: "ESIC Model Hospital, Rajajinagar", area: "Rajajinagar" },
];

export const isRegisteredHospital = (id: string) => registeredHospitals.some((h) => h.id === id);

export const securityCases=Object.freeze({roles:'',staffchange:'',branches:'AB',orders:'AAB',moves:'A',requests:'AB',profile:'AB',materials:'AA',claims:'AA',sessions:'',validation:'A',media:'A'});
export const scenarioEmployees=(group,name)=>group==='security'&&name==='staffchange'?[{alias:'STAFF-TRADE-CHANGE',role:'STAFF',branches:['A']}]:[];

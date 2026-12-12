import {tradeTest} from '../helpers/trade.mjs';
import {consultation} from '../helpers/consultations.mjs';
tradeTest('guest','T25: guest consultation and actual staff workflow',async(f,qa)=>consultation(f,qa,false));
tradeTest('customer','T26: signed-in consultation, consent validation and history',async(f,qa)=>consultation(f,qa,true));

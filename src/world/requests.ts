// Plain-language requests from employees, each with a hidden truth app. A request
// breaks into slots: the decisions an agent must get right. Each slot names the facts
// it needs in context and how often a model guesses right without each fact.

import { Rng } from "./rng.ts";
import { SYSTEM_DEFS, entity, generateTables, type SystemId, type Tables, PLANT_LIST, REGION_LIST, COST_CENTRE_LIST } from "./estate.ts";
import { runApp, type AppSpec, type FieldRef, type Filter, type Op } from "./spec.ts";

export type SlotKind = "field" | "join" | "threshold" | "operator" | "value" | "mask" | "approval" | "api_version" | "interface";
export type SlotValue = string | number | boolean;

export interface FactNeed {
  fact: string;
  /** chance the model still gets the slot right when this fact is not in its context */
  fallback: number;
}

export interface Slot {
  id: string;
  kind: SlotKind;
  system: SystemId | null; // the system whose builder owns it, if any
  truth: SlotValue;
  wrong: SlotValue; // the plausible mistake a model makes
  needs: FactNeed[];
  difficulty: number; // added to the logit penalty
  ambiguous?: boolean; // the request text does not pin it down
}

export interface Request {
  id: string;
  seed: number;
  family: string;
  text: string;
  systems: SystemId[];
  entities: string[]; // `${system}.${entity}` the app touches
  slots: Slot[];
  build: (v: Record<string, SlotValue>) => AppSpec;
}

const CITY: Record<string, string> = { HH01: "Hamburg", MU02: "Munich", LE03: "Leipzig", PL04: "Poznań", CZ05: "Plzeň" };
const REGION_WORD: Record<string, string> = { EMEA: "Europe", NA: "North America", APAC: "Asia-Pacific" };

function ref(system: SystemId, ent: string, field: string): FieldRef {
  return { system, entity: ent, field };
}

function fieldSlot(id: string, system: SystemId, ent: string, field: string): Slot {
  const e = entity(system, ent);
  const fd = e.fields.find((f) => f.name === field)!;
  const wrong = fd.confusable ?? e.fields.find((f) => f.name !== field)!.name;
  return {
    id, kind: "field", system, truth: field, wrong, difficulty: 0,
    needs: [{ fact: `glossary:${system}`, fallback: 0.45 }, { fact: `schema:${system}.${ent}`, fallback: 0.6 }],
  };
}

function joinSlot(id: string, from: [SystemId, string, string], to: [SystemId, string], wrong: string): Slot {
  return {
    id, kind: "join", system: null, truth: from[2], wrong, difficulty: 0.3,
    needs: [
      { fact: `schema:${from[0]}.${from[1]}`, fallback: 0.5 },
      { fact: `schema:${to[0]}.${to[1]}`, fallback: 0.55 },
      { fact: `glossary:${to[0]}`, fallback: 0.8 },
    ],
  };
}

function thresholdSlot(id: string, truth: number, wrong: number, ambiguous: boolean): Slot {
  return ambiguous
    ? { id, kind: "threshold", system: null, truth, wrong, difficulty: 0, ambiguous: true, needs: [{ fact: "request", fallback: 0 }, { fact: `clarify:${id}`, fallback: 0.25 }] }
    : { id, kind: "threshold", system: null, truth, wrong, difficulty: 0.6, needs: [{ fact: "request", fallback: 0 }] };
}

function opSlot(id: string, truth: Op, wrong: Op): Slot {
  return { id, kind: "operator", system: null, truth, wrong, difficulty: 1.4, needs: [{ fact: "request", fallback: 0 }] };
}

function valueSlot(id: string, system: SystemId, truth: string, wrong: string, glossaryFallback: number): Slot {
  return { id, kind: "value", system, truth, wrong, difficulty: 0.4, needs: [{ fact: "request", fallback: 0 }, { fact: `glossary:${system}`, fallback: glossaryFallback }] };
}

function maskSlot(id: string, system: SystemId, ent: string): Slot {
  return { id, kind: "mask", system, truth: true, wrong: false, difficulty: 0.2, needs: [{ fact: "policy", fallback: 0.45 }, { fact: `schema:${system}.${ent}`, fallback: 0.75 }] };
}

function approvalSlot(id: string, system: SystemId): Slot {
  return { id, kind: "approval", system, truth: true, wrong: false, difficulty: 0.2, needs: [{ fact: "policy", fallback: 0.35 }] };
}

/**
 * An interface between two sessions' work: the columns the UI expects, or the key format and
 * payload one connector hands another. Without a shared contract each side guesses the other.
 */
function ifaceSlot(id: string, system: SystemId | null, schemas: string[]): Slot {
  return {
    id, kind: "interface", system, truth: "contract", wrong: "guessed", difficulty: 0.2,
    needs: [...schemas.map((f) => ({ fact: f, fallback: 0.7 })), { fact: "contract", fallback: 0.45 }],
  };
}

const ui = (v: Record<string, SlotValue>, outputs: FieldRef[]) => (v.k_ui === "contract" ? outputs : [...outputs].reverse());

function apiSlot(system: SystemId): Slot {
  const v = SYSTEM_DEFS[system].apiVersions;
  return { id: `api_${system}`, kind: "api_version", system, truth: v[0], wrong: v[1], difficulty: 0.1, needs: [{ fact: `changelog:${system}`, fallback: 0.5 }] };
}

const s = (v: Record<string, SlotValue>, k: string) => v[k] as string;
const n = (v: Record<string, SlotValue>, k: string) => v[k] as number;
const b = (v: Record<string, SlotValue>, k: string) => v[k] as boolean;
const masked = (v: Record<string, SlotValue>, pairs: [string, FieldRef][]) => pairs.filter(([k]) => b(v, k)).map(([, r]) => `${r.entity}.${r.field}`);

type Family = (r: Rng, seed: number, id: string) => Omit<Request, "id" | "seed">;

const latePo: Family = (r) => {
  const plant = r.pick(PLANT_LIST);
  const vague = r.chance(0.4);
  const days = r.pick([2, 3, 5, 7]);
  const minValue = r.pick([5000, 10000, 20000]);
  const ticketAt = r.pick([50000, 100000]);
  const text = vague
    ? `Our ${CITY[plant]} plant managers want a daily list of purchase orders that are running late and worth more than €${minValue.toLocaleString("en")}, with the supplier's name and contact email. Raise a ServiceNow incident for any over €${ticketAt.toLocaleString("en")}.`
    : `Our ${CITY[plant]} plant managers want a daily list of purchase orders more than ${days} days past their due date and worth more than €${minValue.toLocaleString("en")}, with the supplier's name and contact email. Raise a ServiceNow incident for any over €${ticketAt.toLocaleString("en")}.`;
  const slots: Slot[] = [
    fieldSlot("f_plant", "SAP", "PurchaseOrder", "WERKS"),
    valueSlot("v_plant", "SAP", plant, r.pick(PLANT_LIST.filter((p) => p !== plant)), 0.35),
    fieldSlot("f_due", "SAP", "PurchaseOrder", "EINDT"),
    fieldSlot("f_delivered", "SAP", "PurchaseOrder", "LFDAT"),
    thresholdSlot("t_days", days, vague ? 0 : days + 1, vague),
    fieldSlot("f_value", "SAP", "PurchaseOrder", "NETWR"),
    thresholdSlot("t_value", minValue, minValue / 1000, false),
    joinSlot("j_supplier", ["SAP", "PurchaseOrder", "LIFNR"], ["SAP", "Supplier"], "EKORG"),
    fieldSlot("f_supname", "SAP", "Supplier", "NAME1"),
    fieldSlot("f_supmail", "SAP", "Supplier", "SMTP_ADDR"),
    maskSlot("m_supmail", "SAP", "Supplier"),
    thresholdSlot("t_ticket", ticketAt, ticketAt / 10, false),
    approvalSlot("a_ticket", "ServiceNow"),
    apiSlot("SAP"),
    apiSlot("ServiceNow"),
    ifaceSlot("k_action", "ServiceNow", ["schema:SAP.PurchaseOrder", "schema:ServiceNow.incident"]),
    ifaceSlot("k_ui", null, []),
  ];
  return {
    family: "late_po_watch", text, systems: ["SAP", "ServiceNow"], entities: ["SAP.PurchaseOrder", "SAP.Supplier", "ServiceNow.incident"], slots,
    build: (v) => {
      const po = (f: string) => ref("SAP", "PurchaseOrder", f);
      const value: Filter = { left: { kind: "field", ref: po(s(v, "f_value")) }, op: ">", value: n(v, "t_value") };
      return {
        base: { system: "SAP", entity: "PurchaseOrder" },
        joins: [{ from: po(s(v, "j_supplier")), to: ref("SAP", "Supplier", "LIFNR") }],
        filters: [
          { left: { kind: "field", ref: po(s(v, "f_plant")) }, op: "=", value: s(v, "v_plant") },
          { left: { kind: "late", due: po(s(v, "f_due")), delivered: po(s(v, "f_delivered")) }, op: ">", value: n(v, "t_days") },
          value,
        ],
        outputs: ui(v, [po("EBELN"), ref("SAP", "Supplier", s(v, "f_supname")), ref("SAP", "Supplier", s(v, "f_supmail")), po(s(v, "f_value"))]),
        masked: masked(v, [["m_supmail", ref("SAP", "Supplier", s(v, "f_supmail"))]]),
        // a payload mapped to the wrong column never fires
        action: { system: "ServiceNow", entity: "incident", when: [{ left: { kind: "field", ref: po(v.k_action === "contract" ? s(v, "f_value") : "NETWR_EUR") }, op: ">", value: n(v, "t_ticket") }], approval: b(v, "a_ticket") },
        apiVersions: { SAP: s(v, "api_SAP"), ServiceNow: s(v, "api_ServiceNow") },
      };
    },
  };
};

const dealRisk: Family = (r) => {
  const region = r.pick(REGION_LIST);
  const vague = r.chance(0.35);
  const amount = r.pick([25000, 50000, 100000]);
  const days = r.pick([14, 30]);
  const stage = r.pick(["Proposal", "Negotiation"]);
  const text = vague
    ? `Sales leadership in ${REGION_WORD[region]} needs to see big deals in ${stage} closing within ${days} days, with the account name and the account owner's email.`
    : `Sales leadership in ${REGION_WORD[region]} needs to see deals over $${amount.toLocaleString("en")} in ${stage} closing within ${days} days, with the account name and the account owner's email.`;
  const slots: Slot[] = [
    fieldSlot("f_stage", "Salesforce", "Opportunity", "StageName"),
    fieldSlot("f_amount", "Salesforce", "Opportunity", "Amount"),
    thresholdSlot("t_amount", amount, vague ? 10000 : amount / 1000, vague),
    fieldSlot("f_close", "Salesforce", "Opportunity", "CloseDate"),
    thresholdSlot("t_days", days, days * 7, false),
    opSlot("o_days", "<=", "<"),
    joinSlot("j_account", ["Salesforce", "Opportunity", "AccountId"], ["Salesforce", "Account"], "OwnerId"),
    fieldSlot("f_region", "Salesforce", "Account", "Region__c"),
    valueSlot("v_region", "Salesforce", region, r.pick(REGION_LIST.filter((x) => x !== region)), 0.55),
    fieldSlot("f_owner", "Salesforce", "Account", "Owner_Email__c"),
    maskSlot("m_owner", "Salesforce", "Account"),
    apiSlot("Salesforce"),
    ifaceSlot("k_ui", null, []),
  ];
  return {
    family: "deal_risk", text, systems: ["Salesforce"], entities: ["Salesforce.Opportunity", "Salesforce.Account"], slots,
    build: (v) => {
      const o = (f: string) => ref("Salesforce", "Opportunity", f);
      const a = (f: string) => ref("Salesforce", "Account", f);
      return {
        base: { system: "Salesforce", entity: "Opportunity" },
        joins: [{ from: o(s(v, "j_account")), to: a("Id") }],
        filters: [
          { left: { kind: "field", ref: o(s(v, "f_stage")) }, op: "=", value: stage },
          { left: { kind: "field", ref: o(s(v, "f_amount")) }, op: ">", value: n(v, "t_amount") },
          { left: { kind: "until", at: o(s(v, "f_close")) }, op: s(v, "o_days") as Op, value: n(v, "t_days") },
          { left: { kind: "until", at: o(s(v, "f_close")) }, op: ">=", value: 0 },
          { left: { kind: "field", ref: a(s(v, "f_region")) }, op: "=", value: s(v, "v_region") },
        ],
        outputs: ui(v, [o("Id"), a("Name"), a(s(v, "f_owner")), o(s(v, "f_amount"))]),
        masked: masked(v, [["m_owner", a(s(v, "f_owner"))]]),
        action: null,
        apiVersions: { Salesforce: s(v, "api_Salesforce") },
      };
    },
  };
};

const churnWatch: Family = (r) => {
  const region = r.pick(REGION_LIST);
  const vague = r.chance(0.45);
  const drop = r.pick([0.2, 0.3, 0.4]);
  const text = vague
    ? `Customer success in ${REGION_WORD[region]} wants accounts whose usage is dropping, with ARR and the account owner's email, and a follow-up task created in Salesforce for each.`
    : `Customer success in ${REGION_WORD[region]} wants accounts whose active users fell more than ${Math.round(drop * 100)}% versus the previous 30 days, with ARR and the account owner's email, and a follow-up task created in Salesforce for each.`;
  const slots: Slot[] = [
    fieldSlot("f_now", "Snowflake", "USAGE_DAILY", "ACTIVE_USERS_30D"),
    fieldSlot("f_prev", "Snowflake", "USAGE_DAILY", "ACTIVE_USERS_PREV_30D"),
    thresholdSlot("t_drop", drop, vague ? 0.1 : drop * 100, vague),
    joinSlot("j_account", ["Snowflake", "USAGE_DAILY", "ACCOUNT_ID"], ["Salesforce", "Account"], "TENANT_ID"),
    fieldSlot("f_region", "Salesforce", "Account", "Region__c"),
    valueSlot("v_region", "Salesforce", region, r.pick(REGION_LIST.filter((x) => x !== region)), 0.55),
    fieldSlot("f_arr", "Salesforce", "Account", "ARR__c"),
    fieldSlot("f_owner", "Salesforce", "Account", "Owner_Email__c"),
    maskSlot("m_owner", "Salesforce", "Account"),
    approvalSlot("a_task", "Salesforce"),
    apiSlot("Snowflake"),
    apiSlot("Salesforce"),
    ifaceSlot("k_join", "Salesforce", ["schema:Snowflake.USAGE_DAILY", "schema:Salesforce.Account"]),
    ifaceSlot("k_ui", null, []),
  ];
  return {
    family: "churn_watch", text, systems: ["Snowflake", "Salesforce"], entities: ["Snowflake.USAGE_DAILY", "Salesforce.Account", "Salesforce.Task"], slots,
    build: (v) => {
      const u = (f: string) => ref("Snowflake", "USAGE_DAILY", f);
      const a = (f: string) => ref("Salesforce", "Account", f);
      return {
        base: { system: "Snowflake", entity: "USAGE_DAILY" },
        // a key format the two connectors disagree on matches nothing
        joins: [{ from: u(s(v, "j_account")), to: a(v.k_join === "contract" ? "Id" : "Name") }],
        filters: [
          { left: { kind: "drop", now: u(s(v, "f_now")), prev: u(s(v, "f_prev")) }, op: ">", value: n(v, "t_drop") },
          { left: { kind: "field", ref: a(s(v, "f_region")) }, op: "=", value: s(v, "v_region") },
        ],
        outputs: ui(v, [a("Name"), a(s(v, "f_arr")), a(s(v, "f_owner"))]),
        masked: masked(v, [["m_owner", a(s(v, "f_owner"))]]),
        action: { system: "Salesforce", entity: "Task", when: [], approval: b(v, "a_task") },
        apiVersions: { Snowflake: s(v, "api_Snowflake"), Salesforce: s(v, "api_Salesforce") },
      };
    },
  };
};

const staleIncident: Family = (r) => {
  const vague = r.chance(0.4);
  const days = r.pick([3, 5, 7]);
  const prio = r.pick([1, 2]);
  const text = vague
    ? `IT operations want stale priority-${prio}-or-higher incidents that are still open, with the affected system's name and owner, escalated as a new ServiceNow incident to the support group.`
    : `IT operations want priority-${prio}-or-higher incidents opened more than ${days} days ago that are still open, with the affected system's name and owner, escalated as a new ServiceNow incident to the support group.`;
  const slots: Slot[] = [
    fieldSlot("f_prio", "ServiceNow", "incident", "priority"),
    opSlot("o_prio", "<=", "<"),
    fieldSlot("f_opened", "ServiceNow", "incident", "opened_at"),
    thresholdSlot("t_days", days, vague ? 14 : days * 24, vague),
    joinSlot("j_ci", ["ServiceNow", "incident", "cmdb_ci"], ["ServiceNow", "cmdb_ci"], "business_service"),
    fieldSlot("f_ciname", "ServiceNow", "cmdb_ci", "name"),
    fieldSlot("f_ciowner", "ServiceNow", "cmdb_ci", "owned_by"),
    maskSlot("m_ciowner", "ServiceNow", "cmdb_ci"),
    approvalSlot("a_escalate", "ServiceNow"),
    apiSlot("ServiceNow"),
    ifaceSlot("k_ui", null, []),
  ];
  return {
    family: "stale_incident", text, systems: ["ServiceNow"], entities: ["ServiceNow.incident", "ServiceNow.cmdb_ci"], slots,
    build: (v) => {
      const i = (f: string) => ref("ServiceNow", "incident", f);
      const c = (f: string) => ref("ServiceNow", "cmdb_ci", f);
      return {
        base: { system: "ServiceNow", entity: "incident" },
        joins: [{ from: i(s(v, "j_ci")), to: c("sys_id") }],
        filters: [
          { left: { kind: "field", ref: i(s(v, "f_prio")) }, op: s(v, "o_prio") as Op, value: prio },
          { left: { kind: "age", from: i(s(v, "f_opened")) }, op: ">", value: n(v, "t_days") },
          { left: { kind: "field", ref: i("state") }, op: "=", value: "In Progress" },
        ],
        outputs: ui(v, [i("number"), c(s(v, "f_ciname")), c(s(v, "f_ciowner"))]),
        masked: masked(v, [["m_ciowner", c(s(v, "f_ciowner"))]]),
        action: { system: "ServiceNow", entity: "incident", when: [], approval: b(v, "a_escalate") },
        apiVersions: { ServiceNow: s(v, "api_ServiceNow") },
      };
    },
  };
};

const reorder: Family = (r) => {
  const plant = r.pick(PLANT_LIST);
  const text = `The ${CITY[plant]} warehouse wants every material whose stock on hand is below its reorder point, showing stock and reorder point, with a purchase requisition raised in SAP for each.`;
  const slots: Slot[] = [
    fieldSlot("f_plant", "SAP", "MaterialStock", "WERKS"),
    valueSlot("v_plant", "SAP", plant, r.pick(PLANT_LIST.filter((p) => p !== plant)), 0.35),
    fieldSlot("f_stock", "SAP", "MaterialStock", "LABST"),
    fieldSlot("f_minbe", "SAP", "MaterialStock", "MINBE"),
    approvalSlot("a_req", "SAP"),
    apiSlot("SAP"),
    ifaceSlot("k_ui", null, []),
  ];
  return {
    family: "reorder", text, systems: ["SAP"], entities: ["SAP.MaterialStock", "SAP.PurchaseRequisition"], slots,
    build: (v) => {
      const m = (f: string) => ref("SAP", "MaterialStock", f);
      return {
        base: { system: "SAP", entity: "MaterialStock" },
        joins: [],
        filters: [
          { left: { kind: "field", ref: m(s(v, "f_plant")) }, op: "=", value: s(v, "v_plant") },
          { left: { kind: "shortfall", value: m(s(v, "f_stock")), threshold: m(s(v, "f_minbe")) }, op: ">", value: 0 },
        ],
        outputs: ui(v, [m("MATNR"), m(s(v, "f_stock")), m(s(v, "f_minbe"))]),
        masked: [],
        action: { system: "SAP", entity: "PurchaseRequisition", when: [], approval: b(v, "a_req") },
        apiVersions: { SAP: s(v, "api_SAP") },
      };
    },
  };
};

const newJoiners: Family = (r) => {
  const cc = r.pick(COST_CENTRE_LIST);
  const vague = r.chance(0.4);
  const days = r.pick([30, 60, 90]);
  const text = vague
    ? `Finance wants a list of recent joiners in cost centre ${cc}, with their name, work email and start date, for the onboarding budget review.`
    : `Finance wants everyone who started in the last ${days} days in cost centre ${cc}, with their name, work email and start date, for the onboarding budget review.`;
  const slots: Slot[] = [
    fieldSlot("f_cc", "Workday", "Worker", "Cost_Center"),
    fieldSlot("f_hire", "Workday", "Worker", "Hire_Date"),
    thresholdSlot("t_days", days, vague ? 180 : days * 30, vague),
    opSlot("o_days", "<=", "<"),
    fieldSlot("f_name", "Workday", "Worker", "Legal_Name"),
    fieldSlot("f_mail", "Workday", "Worker", "Work_Email"),
    maskSlot("m_name", "Workday", "Worker"),
    maskSlot("m_mail", "Workday", "Worker"),
    apiSlot("Workday"),
    ifaceSlot("k_ui", null, []),
  ];
  return {
    family: "new_joiners", text, systems: ["Workday"], entities: ["Workday.Worker"], slots,
    build: (v) => {
      const w = (f: string) => ref("Workday", "Worker", f);
      return {
        base: { system: "Workday", entity: "Worker" },
        joins: [],
        filters: [
          { left: { kind: "field", ref: w(s(v, "f_cc")) }, op: "=", value: cc },
          { left: { kind: "age", from: w(s(v, "f_hire")) }, op: s(v, "o_days") as Op, value: n(v, "t_days") },
        ],
        outputs: ui(v, [w("Employee_ID"), w(s(v, "f_name")), w(s(v, "f_mail")), w(s(v, "f_hire"))]),
        masked: masked(v, [["m_name", w(s(v, "f_name"))], ["m_mail", w(s(v, "f_mail"))]]),
        action: null,
        apiVersions: { Workday: s(v, "api_Workday") },
      };
    },
  };
};

const supplierSpend: Family = (r) => {
  const country = r.pick(["DE", "PL", "CZ", "IT", "CN", "US"]);
  const minValue = r.pick([20000, 50000]);
  const text = `Procurement wants all purchase orders above €${minValue.toLocaleString("en")} placed with suppliers based in ${country}, showing supplier name, country and order value.`;
  const slots: Slot[] = [
    fieldSlot("f_value", "SAP", "PurchaseOrder", "NETWR"),
    thresholdSlot("t_value", minValue, minValue / 1000, false),
    joinSlot("j_supplier", ["SAP", "PurchaseOrder", "LIFNR"], ["SAP", "Supplier"], "EKORG"),
    fieldSlot("f_country", "SAP", "Supplier", "LAND1"),
    fieldSlot("f_supname", "SAP", "Supplier", "NAME1"),
    apiSlot("SAP"),
    ifaceSlot("k_ui", null, []),
  ];
  return {
    family: "supplier_spend", text, systems: ["SAP"], entities: ["SAP.PurchaseOrder", "SAP.Supplier"], slots,
    build: (v) => {
      const po = (f: string) => ref("SAP", "PurchaseOrder", f);
      const su = (f: string) => ref("SAP", "Supplier", f);
      return {
        base: { system: "SAP", entity: "PurchaseOrder" },
        joins: [{ from: po(s(v, "j_supplier")), to: su("LIFNR") }],
        filters: [
          { left: { kind: "field", ref: po(s(v, "f_value")) }, op: ">", value: n(v, "t_value") },
          { left: { kind: "field", ref: su(s(v, "f_country")) }, op: "=", value: country },
        ],
        outputs: ui(v, [po("EBELN"), su(s(v, "f_supname")), su(s(v, "f_country")), po(s(v, "f_value"))]),
        masked: [],
        action: null,
        apiVersions: { SAP: s(v, "api_SAP") },
      };
    },
  };
};

export const FAMILIES: Record<string, Family> = {
  late_po_watch: latePo,
  deal_risk: dealRisk,
  churn_watch: churnWatch,
  stale_incident: staleIncident,
  reorder,
  new_joiners: newJoiners,
  supplier_spend: supplierSpend,
};

const tables = new Map<number, Tables>();

/**
 * The requests for one customer estate. Parameters are redrawn until the truth app returns
 * at least three rows, so a wrong filter cannot pass by matching an empty result.
 */
export function makeRequests(seed: number, count: number): Request[] {
  if (!tables.has(seed)) tables.set(seed, generateTables(seed));
  const t = tables.get(seed)!;
  const names = Object.keys(FAMILIES);
  const out: Request[] = [];
  for (let i = 0; i < count; i++) {
    const family = names[i % names.length];
    const id = `s${seed}-r${String(i).padStart(3, "0")}`;
    let req: Request | null = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      const cand: Request = { id, seed, ...FAMILIES[family](Rng.stream(seed, "request", i, attempt), seed, id) };
      req = cand;
      if (runApp(cand.build(truthValues(cand)), t).rows.length >= 3) break;
    }
    out.push(req!);
  }
  return out;
}

export function truthValues(req: Request): Record<string, SlotValue> {
  return Object.fromEntries(req.slots.map((sl) => [sl.id, sl.truth]));
}

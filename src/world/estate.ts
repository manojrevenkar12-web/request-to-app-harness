// The simulated enterprise estate: five systems, their entities and fields, and the
// data behind them. Technical field names follow each vendor's style (SAP tables use
// short German-derived names), so mapping a business term to a field needs the glossary.

import { Rng } from "./rng.ts";

export type SystemId = "SAP" | "ServiceNow" | "Salesforce" | "Snowflake" | "Workday";
export const SYSTEMS: SystemId[] = ["SAP", "ServiceNow", "Salesforce", "Snowflake", "Workday"];

export type FieldType = "id" | "num" | "day" | "text" | "email";

export interface FieldDef {
  name: string; // technical name
  term: string; // business term used by employees
  type: FieldType;
  pii: boolean;
  /** a field with a similar name or meaning; what a model guesses when it lacks the glossary */
  confusable?: string;
}

export interface EntityDef {
  system: SystemId;
  name: string;
  key: string;
  writable: boolean;
  fields: FieldDef[];
}

export interface SystemDef {
  id: SystemId;
  /** API versions offered; the first is current, the rest are deprecated and fail in production */
  apiVersions: string[];
  writeNeedsApproval: boolean;
}

export const SYSTEM_DEFS: Record<SystemId, SystemDef> = {
  SAP: { id: "SAP", apiVersions: ["odata-v4", "odata-v2"], writeNeedsApproval: true },
  ServiceNow: { id: "ServiceNow", apiVersions: ["table-api-v2", "table-api-v1"], writeNeedsApproval: true },
  Salesforce: { id: "Salesforce", apiVersions: ["v62.0", "v58.0"], writeNeedsApproval: true },
  Snowflake: { id: "Snowflake", apiVersions: ["sql-api-v2", "sql-api-v1"], writeNeedsApproval: false },
  Workday: { id: "Workday", apiVersions: ["wql-v1", "soap-v40"], writeNeedsApproval: true },
};

export const ENTITIES: EntityDef[] = [
  {
    system: "SAP", name: "PurchaseOrder", key: "EBELN", writable: false,
    fields: [
      { name: "EBELN", term: "purchase order number", type: "id", pii: false },
      { name: "WERKS", term: "plant", type: "text", pii: false, confusable: "LGORT" },
      { name: "LIFNR", term: "supplier", type: "id", pii: false, confusable: "EKORG" },
      { name: "NETWR", term: "order value", type: "num", pii: false, confusable: "BRTWR" },
      { name: "EINDT", term: "due date", type: "day", pii: false, confusable: "BEDAT" },
      { name: "LFDAT", term: "delivered date", type: "day", pii: false, confusable: "EINDT" },
      { name: "LGORT", term: "storage location", type: "text", pii: false },
      { name: "EKORG", term: "purchasing organisation", type: "text", pii: false },
      { name: "BRTWR", term: "gross value", type: "num", pii: false },
      { name: "BEDAT", term: "order date", type: "day", pii: false },
    ],
  },
  {
    system: "SAP", name: "Supplier", key: "LIFNR", writable: false,
    fields: [
      { name: "LIFNR", term: "supplier", type: "id", pii: false },
      { name: "NAME1", term: "supplier name", type: "text", pii: false, confusable: "SORTL" },
      { name: "SMTP_ADDR", term: "supplier contact email", type: "email", pii: true, confusable: "TELF1" },
      { name: "LAND1", term: "supplier country", type: "text", pii: false, confusable: "REGIO" },
      { name: "SORTL", term: "search term", type: "text", pii: false },
      { name: "TELF1", term: "telephone", type: "text", pii: true },
      { name: "REGIO", term: "region", type: "text", pii: false },
    ],
  },
  {
    system: "SAP", name: "MaterialStock", key: "MATNR", writable: false,
    fields: [
      { name: "MATNR", term: "material", type: "id", pii: false },
      { name: "WERKS", term: "plant", type: "text", pii: false, confusable: "LGORT" },
      { name: "LABST", term: "stock on hand", type: "num", pii: false, confusable: "INSME" },
      { name: "MINBE", term: "reorder point", type: "num", pii: false, confusable: "EISBE" },
      { name: "LGORT", term: "storage location", type: "text", pii: false },
      { name: "INSME", term: "stock in quality inspection", type: "num", pii: false },
      { name: "EISBE", term: "safety stock", type: "num", pii: false },
    ],
  },
  {
    system: "SAP", name: "PurchaseRequisition", key: "BANFN", writable: true,
    fields: [{ name: "BANFN", term: "purchase requisition", type: "id", pii: false }],
  },
  {
    system: "ServiceNow", name: "incident", key: "number", writable: true,
    fields: [
      { name: "number", term: "incident number", type: "id", pii: false },
      { name: "priority", term: "priority", type: "num", pii: false, confusable: "urgency" },
      { name: "opened_at", term: "opened", type: "day", pii: false, confusable: "sys_updated_on" },
      { name: "state", term: "state", type: "text", pii: false },
      { name: "cmdb_ci", term: "affected system", type: "id", pii: false, confusable: "business_service" },
      { name: "caller_id", term: "reported by", type: "email", pii: true, confusable: "opened_by" },
      { name: "urgency", term: "urgency", type: "num", pii: false },
      { name: "sys_updated_on", term: "last updated", type: "day", pii: false },
      { name: "business_service", term: "business service", type: "id", pii: false },
      { name: "opened_by", term: "opened by", type: "email", pii: true },
    ],
  },
  {
    system: "ServiceNow", name: "cmdb_ci", key: "sys_id", writable: false,
    fields: [
      { name: "sys_id", term: "affected system", type: "id", pii: false },
      { name: "name", term: "system name", type: "text", pii: false },
      { name: "owned_by", term: "system owner", type: "email", pii: true, confusable: "managed_by" },
      { name: "support_group", term: "support group", type: "text", pii: false },
      { name: "managed_by", term: "managed by", type: "email", pii: true },
    ],
  },
  {
    system: "Salesforce", name: "Opportunity", key: "Id", writable: false,
    fields: [
      { name: "Id", term: "opportunity", type: "id", pii: false },
      { name: "AccountId", term: "account", type: "id", pii: false, confusable: "OwnerId" },
      { name: "StageName", term: "stage", type: "text", pii: false, confusable: "ForecastCategory" },
      { name: "Amount", term: "deal size", type: "num", pii: false, confusable: "ExpectedRevenue" },
      { name: "CloseDate", term: "close date", type: "day", pii: false, confusable: "LastActivityDate" },
      { name: "OwnerId", term: "opportunity owner", type: "id", pii: false },
      { name: "ForecastCategory", term: "forecast category", type: "text", pii: false },
      { name: "ExpectedRevenue", term: "expected revenue", type: "num", pii: false },
      { name: "LastActivityDate", term: "last activity", type: "day", pii: false },
    ],
  },
  {
    system: "Salesforce", name: "Account", key: "Id", writable: false,
    fields: [
      { name: "Id", term: "account", type: "id", pii: false },
      { name: "Name", term: "account name", type: "text", pii: false },
      { name: "Owner_Email__c", term: "account owner email", type: "email", pii: true, confusable: "Billing_Email__c" },
      { name: "Region__c", term: "region", type: "text", pii: false, confusable: "BillingCountry" },
      { name: "ARR__c", term: "annual recurring revenue", type: "num", pii: false, confusable: "AnnualRevenue" },
      { name: "Billing_Email__c", term: "billing email", type: "email", pii: true },
      { name: "BillingCountry", term: "billing country", type: "text", pii: false },
      { name: "AnnualRevenue", term: "annual revenue", type: "num", pii: false },
    ],
  },
  {
    system: "Salesforce", name: "Task", key: "Id", writable: true,
    fields: [{ name: "Id", term: "task", type: "id", pii: false }],
  },
  {
    system: "Snowflake", name: "USAGE_DAILY", key: "ACCOUNT_ID", writable: false,
    fields: [
      { name: "ACCOUNT_ID", term: "account", type: "id", pii: false, confusable: "TENANT_ID" },
      { name: "ACTIVE_USERS_30D", term: "active users", type: "num", pii: false, confusable: "SEATS" },
      { name: "ACTIVE_USERS_PREV_30D", term: "active users last period", type: "num", pii: false, confusable: "SEATS" },
      { name: "TENANT_ID", term: "tenant", type: "id", pii: false },
      { name: "SEATS", term: "licensed seats", type: "num", pii: false },
    ],
  },
  {
    system: "Workday", name: "Worker", key: "Employee_ID", writable: false,
    fields: [
      { name: "Employee_ID", term: "employee", type: "id", pii: false },
      { name: "Legal_Name", term: "employee name", type: "text", pii: true, confusable: "Preferred_Name" },
      { name: "Work_Email", term: "employee email", type: "email", pii: true, confusable: "Home_Email" },
      { name: "Cost_Center", term: "cost centre", type: "text", pii: false, confusable: "Supervisory_Org" },
      { name: "Hire_Date", term: "start date", type: "day", pii: false, confusable: "Original_Hire_Date" },
      { name: "Worker_Type", term: "worker type", type: "text", pii: false },
      { name: "Preferred_Name", term: "preferred name", type: "text", pii: true },
      { name: "Home_Email", term: "home email", type: "email", pii: true },
      { name: "Supervisory_Org", term: "team", type: "text", pii: false },
      { name: "Original_Hire_Date", term: "first hire date", type: "day", pii: false },
    ],
  },
];

export function entity(system: SystemId, name: string): EntityDef {
  const e = ENTITIES.find((x) => x.system === system && x.name === name);
  if (!e) throw new Error(`unknown entity ${system}.${name}`);
  return e;
}

export function fieldDef(system: SystemId, ent: string, name: string): FieldDef | undefined {
  return entity(system, ent).fields.find((f) => f.name === name);
}

export type Row = Record<string, string | number | null>;
export type Tables = Record<string, Row[]>; // key `${system}.${entity}`

export const tableKey = (system: SystemId, ent: string) => `${system}.${ent}`;

const PLANTS = ["HH01", "MU02", "LE03", "PL04", "CZ05"];
const COUNTRIES = ["DE", "PL", "CZ", "IT", "CN", "US"];
const REGIONS = ["EMEA", "NA", "APAC"];
const STAGES = ["Prospecting", "Qualification", "Proposal", "Negotiation", "Closed Won"];
const COST_CENTRES = ["CC-100", "CC-200", "CC-300", "CC-400"];

/** Data for one customer's estate. Today is day 0; negative days are in the past. */
export function generateTables(seed: number): Tables {
  const r = Rng.stream(seed, "estate");
  const t: Tables = {};
  const suppliers: Row[] = [];
  for (let i = 0; i < 40; i++) {
    suppliers.push({
      LIFNR: `V${1000 + i}`, NAME1: `Supplier ${i}`, SMTP_ADDR: `buyer${i}@supplier${i}.example`,
      LAND1: r.pick(COUNTRIES), SORTL: `S${i}`, TELF1: `+49 40 ${100000 + i}`, REGIO: r.pick(["N", "S", "E", "W"]),
    });
  }
  t["SAP.Supplier"] = suppliers;
  const pos: Row[] = [];
  for (let i = 0; i < 1500; i++) {
    const due = -r.int(0, 60);
    const delivered = r.chance(0.7) ? due + Math.round(r.normal() * 4 + 1.5) : null;
    const value = Math.round(Math.exp(8 + r.normal() * 1.2));
    pos.push({
      EBELN: `45${String(100000 + i)}`, WERKS: r.pick(PLANTS), LIFNR: `V${1000 + r.int(0, 39)}`,
      NETWR: value, BRTWR: Math.round(value * 1.19), EINDT: due, LFDAT: delivered === null ? null : Math.min(delivered, 0),
      LGORT: `L${r.int(1, 9)}`, EKORG: `EK${r.int(1, 3)}`, BEDAT: due - r.int(10, 40),
    });
  }
  t["SAP.PurchaseOrder"] = pos;
  const stock: Row[] = [];
  for (let i = 0; i < 300; i++) {
    const minbe = r.int(20, 200);
    stock.push({
      MATNR: `M${10000 + i}`, WERKS: r.pick(PLANTS), LABST: Math.max(0, Math.round(minbe * (0.4 + r.next() * 1.4))),
      MINBE: minbe, LGORT: `L${r.int(1, 9)}`, INSME: r.int(0, 30), EISBE: Math.round(minbe * 0.5),
    });
  }
  t["SAP.MaterialStock"] = stock;
  const cis: Row[] = [];
  for (let i = 0; i < 80; i++) {
    cis.push({ sys_id: `ci${i}`, name: `app-${i}`, owned_by: `owner${i}@corp.example`, support_group: `SG-${r.int(1, 6)}`, managed_by: `mgr${i}@corp.example` });
  }
  t["ServiceNow.cmdb_ci"] = cis;
  const inc: Row[] = [];
  for (let i = 0; i < 500; i++) {
    const opened = -r.int(0, 20);
    inc.push({
      number: `INC${100000 + i}`, priority: r.int(1, 5), opened_at: opened, state: r.pick(["New", "In Progress", "On Hold", "Resolved"]),
      cmdb_ci: `ci${r.int(0, 79)}`, caller_id: `user${r.int(0, 999)}@corp.example`, urgency: r.int(1, 3),
      sys_updated_on: Math.min(0, opened + r.int(0, 5)), business_service: `bs${r.int(0, 20)}`, opened_by: `agent${r.int(0, 50)}@corp.example`,
    });
  }
  t["ServiceNow.incident"] = inc;
  const accts: Row[] = [];
  for (let i = 0; i < 150; i++) {
    const arr = Math.round(Math.exp(11 + r.normal()));
    accts.push({
      Id: `001${i}`, Name: `Account ${i}`, Owner_Email__c: `ae${r.int(0, 20)}@corp.example`, Region__c: r.pick(REGIONS),
      ARR__c: arr, Billing_Email__c: `billing${i}@cust.example`, BillingCountry: r.pick(COUNTRIES), AnnualRevenue: arr * r.int(20, 200),
    });
  }
  t["Salesforce.Account"] = accts;
  const opps: Row[] = [];
  for (let i = 0; i < 1500; i++) {
    const amount = Math.round(Math.exp(10.5 + r.normal() * 1.1));
    opps.push({
      Id: `006${i}`, AccountId: `001${r.int(0, 149)}`, StageName: r.pick(STAGES), Amount: amount, CloseDate: r.int(-10, 90),
      OwnerId: `005${r.int(0, 20)}`, ForecastCategory: r.pick(["Pipeline", "Best Case", "Commit"]), ExpectedRevenue: Math.round(amount * r.next()),
      LastActivityDate: -r.int(0, 45),
    });
  }
  t["Salesforce.Opportunity"] = opps;
  const usage: Row[] = [];
  for (let i = 0; i < 150; i++) {
    const prev = r.int(5, 400);
    usage.push({ ACCOUNT_ID: `001${i}`, ACTIVE_USERS_30D: Math.round(prev * (0.4 + r.next() * 0.9)), ACTIVE_USERS_PREV_30D: prev, TENANT_ID: `t${i}`, SEATS: prev + r.int(0, 100) });
  }
  t["Snowflake.USAGE_DAILY"] = usage;
  const workers: Row[] = [];
  for (let i = 0; i < 400; i++) {
    workers.push({
      Employee_ID: `E${5000 + i}`, Legal_Name: `Person ${i}`, Work_Email: `p${i}@corp.example`, Cost_Center: r.pick(COST_CENTRES),
      Hire_Date: -r.int(0, 2000), Worker_Type: r.pick(["Employee", "Contractor"]), Preferred_Name: `P${i}`, Home_Email: `p${i}@home.example`,
      Supervisory_Org: `ORG-${r.int(1, 12)}`, Original_Hire_Date: -r.int(0, 4000),
    });
  }
  t["Workday.Worker"] = workers;
  return t;
}

/** Fraction of PII fields the customer's data catalogue labels as PII. Unlabelled ones only a reviewer can catch. */
export function catalogueLabelsPii(seed: number, system: SystemId, ent: string, field: string): boolean {
  return Rng.stream(seed, "catalogue", system, ent, field).next() < 0.85;
}

export const PLANT_LIST = PLANTS;
export const REGION_LIST = REGIONS;
export const COST_CENTRE_LIST = COST_CENTRES;

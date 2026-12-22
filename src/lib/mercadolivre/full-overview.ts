export interface FullApiRow {
  sku: string | null;
  name: string;
  inventories: string[];
  inventory_count: number;
  planning_count: number;
  physical_count: number;
  recommendation_count: number;
  planning: number | null;
  physical: number | null;
  available: number | null;
  unavailable: number | null;
  suggested: number | null;
}
export interface FullApiOverview {
  asOf: string;
  unresolved: number;
  summary: {
    inventories: number;
    planning_count: number;
    physical_count: number;
    recommendation_count: number;
    planning: number | null;
    physical: number | null;
    available: number | null;
    unavailable: number | null;
    suggested: number | null;
  };
  rows: FullApiRow[];
}

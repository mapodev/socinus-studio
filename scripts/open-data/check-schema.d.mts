export interface SchemaObject {
  type: string;
  name: string;
  tbl: string;
  sql: string | null;
  cols: string[];
}
export interface AllowedSchema {
  tables: Record<string, string[]>;
  fts5: Record<string, string[]>;
  indexes: string[];
}
export const SCHEMA: AllowedSchema;
export function readSchema(file: string): SchemaObject[];
export function schemaFindings(objects: SchemaObject[], schema?: AllowedSchema): string[];

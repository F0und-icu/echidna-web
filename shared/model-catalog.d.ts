export interface CatalogModel {
  slug:string;
  display_name:string;
  default_reasoning_level?:string;
  supported_reasoning_levels?:{effort:string;description:string}[];
  context_window?:number;
  max_context_window?:number;
  input_modalities?:string[];
  supports_reasoning_summary_parameter?:boolean;
}
export type ModelCatalogs=Record<string,CatalogModel[]>;

/* CSS Modules 与宿主全局变量的最小类型声明。 */
declare module "*.module.css" {
  const classes: Record<string, string>;
  export default classes;
}

interface Window {
  __ANIC_WIKI_PREFIX__?: string;
  __ModuleLoader__?: {
    load(def: { id: string; factory: (require: (id: string) => unknown) => unknown }): void;
  };
}

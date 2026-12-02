/**
 * CSS Modules 的类型面:构建期由 lightningcss 产出真实映射,运行时类名带 dsws- 前缀
 * (build/preset.mjs 的 CSS_PREFIX),与迁移前自制编译的产物类名一致。
 */
declare module '*.module.css' {
  const classes: { readonly [local: string]: string }
  export default classes
}

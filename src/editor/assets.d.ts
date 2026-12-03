declare module '*.css'
// Monaco internals the editor uses directly (no typings ship for them).
declare module '@monaco/platform/quickinput/common/quickInput.js' {
  export const IQuickInputService: any
}
declare module '@monaco/editor/standalone/browser/standaloneServices.js' {
  export const StandaloneServices: { get(id: any): any }
}
declare module '@monaco/platform/commands/common/commands.js' {
  export const ICommandService: any
}

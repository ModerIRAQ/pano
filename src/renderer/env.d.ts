/**
 * Renderer ambient declarations.
 *
 * React 19 removed the global `JSX` namespace in favour of `React.JSX`. The app
 * annotates components as `JSX.Element`, which reads better than
 * `React.JSX.Element`, so the namespace is re-exposed here rather than rewritten
 * in twenty files.
 *
 * This file also declares `window.pano`, the shape the preload bridge installs.
 * It is derived from the bridge's own type, so adding a method to
 * `src/preload/index.ts` is enough to make it visible here.
 */
import type { JSX as ReactJSX } from 'react'
import type { PanoBridge } from '../preload'

declare global {
  namespace JSX {
    type Element = ReactJSX.Element
    type ElementClass = ReactJSX.ElementClass
    type ElementAttributesProperty = ReactJSX.ElementAttributesProperty
    type ElementChildrenAttribute = ReactJSX.ElementChildrenAttribute
    type IntrinsicAttributes = ReactJSX.IntrinsicAttributes
    type IntrinsicClassAttributes<T> = ReactJSX.IntrinsicClassAttributes<T>
    type IntrinsicElements = ReactJSX.IntrinsicElements
  }

  interface Window {
    pano: PanoBridge
  }
}

export {}

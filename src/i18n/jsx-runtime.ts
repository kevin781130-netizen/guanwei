import { jsx as reactJsx, jsxs as reactJsxs } from 'react/jsx-runtime';
import { localizedType } from './render';
export { Fragment } from 'react/jsx-runtime';
export type { JSX } from 'react/jsx-runtime';
export const jsx: typeof reactJsx = (type, props, key) => reactJsx(localizedType(type), props, key);
export const jsxs: typeof reactJsxs = (type, props, key) => reactJsxs(localizedType(type), props, key);

// Localize displayed React text; never rewrite the DOM, API payloads or form values.
import { createElement, cloneElement, isValidElement, Fragment, forwardRef, type ElementType, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { useLocale, translateText, type Locale } from './locale';

const wrappers = new Map<unknown, ReturnType<typeof forwardRef<unknown, Record<string, any>>>>();
const attributes = ['placeholder', 'title', 'aria-label', 'aria-description', 'aria-valuetext', 'alt', 'label'] as const;
const rawTags = new Set(['script', 'style', 'code', 'pre', 'textarea', 'kbd', 'samp']);

function localizeChild(value: unknown, locale: Locale): any {
  if (typeof value === 'string') return translateText(value, locale);
  if (Array.isArray(value)) return value.map(child => localizeChild(child, locale));
  if (isValidElement(value) && value.type === Fragment) {
    const fragment = value as ReactElement<{ children?: unknown }>;
    return cloneElement(fragment, undefined, localizeChild(fragment.props.children, locale));
  }
  return value;
}
function textOf(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (!Array.isArray(value)) return undefined;
  const parts = value.map(textOf);
  return parts.every(part => part !== undefined) ? parts.join('') : undefined;
}

// A stable component per DOM tag (and React Router Link), preserving refs,
// identity, keys, controlled form values, and current in-progress page state.
export function localizedType(type: unknown): any {
  if (typeof type !== 'string' && type !== Link) return type;
  if (wrappers.has(type)) return wrappers.get(type);
  const Wrapped = forwardRef<unknown, Record<string, any>>((props, ref) => {
    const { locale, active } = useLocale();
    if (!active) return createElement(type as ElementType, ref == null ? props : { ...props, ref });
    const next = { ...props };
    const raw = props.translate === 'no' || props.contentEditable === true || props.contentEditable === 'true';
    if (!raw) {
      for (const attr of attributes) {
        if (typeof next[attr] === 'string') next[attr] = translateText(next[attr], locale);
      }
      if (typeof type !== 'string' || !rawTags.has(type)) {
        if (type === 'option' && next.value == null) {
          const original = textOf(props.children);
          if (original !== undefined) next.value = original;
        }
        if ('children' in props) next.children = localizeChild(props.children, locale);
      }
    }
    if (ref != null) next.ref = ref;
    return createElement(type as ElementType, next);
  });
  Wrapped.displayName = 'Localized(' + (typeof type === 'string' ? type : 'Link') + ')';
  wrappers.set(type, Wrapped);
  return Wrapped;
}

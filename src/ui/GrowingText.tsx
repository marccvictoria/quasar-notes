import { type Ref, type TextareaHTMLAttributes, useImperativeHandle, useLayoutEffect, useRef } from 'react';

/** A text area that grows with its content. */
export function GrowingText({
  value,
  onChange,
  ref,
  ...rest
}: {
  value: string;
  onChange: (value: string) => void;
  ref?: Ref<HTMLTextAreaElement | null>;
} & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'>) {
  const own = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle<HTMLTextAreaElement | null, HTMLTextAreaElement | null>(ref, () => own.current);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the height depends on the text.
  useLayoutEffect(() => {
    const el = own.current;
    if (!el) return;
    const resize = () => {
      el.style.height = '0';
      el.style.height = `${el.scrollHeight}px`;
    };
    resize();
    // Text wraps differently when the window or the sidebar changes width.
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== width) {
        width = el.clientWidth;
        resize();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [value]);
  return <textarea ref={own} rows={1} value={value} onChange={e => onChange(e.target.value)} {...rest} />;
}

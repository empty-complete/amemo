/** Questions one can press: they go as they are. */
export function Asks({
  label,
  items,
  disabled,
  press,
}: {
  label: string;
  items: readonly string[];
  disabled: boolean;
  press: (text: string) => void;
}) {
  if (!items.length) return null;
  return (
    <ul className="asks" aria-label={label}>
      {items.map((text) => (
        <li key={text}>
          <button
            type="button"
            className="asks__one"
            data-lines="2"
            disabled={disabled}
            onClick={() => press(text)}
          >
            {text}
          </button>
        </li>
      ))}
    </ul>
  );
}

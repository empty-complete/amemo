// The person beside the words about them: the first letter of the name on the colour their cursor has in the text.
export function Face({ name, color }: { name: string; color: string }) {
  return (
    <span className="face" style={{ backgroundColor: color }} aria-hidden="true">
      {[...name][0]?.toLocaleUpperCase()}
    </span>
  );
}

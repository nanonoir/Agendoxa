import styles from "./landing.module.css";

// Splits a heading into clipped words for the "mask" preset. The text stays
// in the DOM as plain words separated by spaces, so it reads normally.
export function Words({ text }: { text: string }) {
  const words = text.split(" ");
  return words.map((word, i) => (
    <span key={i}>
      <span className={styles.word}>
        <span data-word>{word}</span>
      </span>
      {i < words.length - 1 && " "}
    </span>
  ));
}

"use client";

/** A <select> that re-submits its form as soon as it changes, so dependent filters appear at once. */
export default function AutoSubmitSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}

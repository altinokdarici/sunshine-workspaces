import { useEffect, useState } from "react";

/** True while the user is scrolling down past `offset`; false when scrolling up. */
export const useHideOnScroll = (offset: number) => {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let lastY = scrollY;
    const onScroll = () => {
      setHidden(scrollY > lastY && scrollY > offset);
      lastY = scrollY;
    };
    addEventListener("scroll", onScroll, {
      passive: true,
    });
    return () => removeEventListener("scroll", onScroll);
  }, [
    offset,
  ]);
  return hidden;
};

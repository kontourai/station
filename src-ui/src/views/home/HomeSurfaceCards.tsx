import type { ComponentProps } from 'react';
import { HomeCardSlot } from '../../components/home/HomeCardSlot';
import { HomeCoordinatorCard } from '../../components/home/HomeCoordinatorCard';

export default function HomeSurfaceCards(
  props: ComponentProps<typeof HomeCardSlot>,
) {
  return (
    <>
      <HomeCardSlot {...props} />
      <HomeCoordinatorCard />
    </>
  );
}

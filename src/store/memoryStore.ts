/**
 * Fares set by Station Managers. They are the only data still kept in memory: moving them to
 * the Route table changes ticket prices, which the team has to decide on first.
 */
export interface RouteTariffEntity {
  id: string;
  stationId: string;
  origin: string;
  destination: string;
  routeName: string;
  stops: number;
  officialFareEtb: number;
  isActive: boolean;
  lastUpdatedAt: string;
  updatedByName: string;
}

export function createSeedStore(): { tariffs: RouteTariffEntity[] } {
  return {
    tariffs: [
      {
        id: 'rte-add-hwa',
        stationId: '',
        origin: 'Addis Ababa',
        destination: 'Hawassa',
        routeName: 'Addis–Hawassa',
        stops: 3,
        officialFareEtb: 650,
        isActive: true,
        lastUpdatedAt: '2026-12-20T08:00:00.000Z',
        updatedByName: 'Mekdes Hailu',
      },
      {
        id: 'rte-add-bjr',
        stationId: '',
        origin: 'Addis Ababa',
        destination: 'Bahir Dar',
        routeName: 'Addis–Bahir Dar',
        stops: 5,
        officialFareEtb: 950,
        isActive: true,
        lastUpdatedAt: '2026-12-18T10:30:00.000Z',
        updatedByName: 'Mekdes Hailu',
      },
      {
        id: 'rte-add-ada',
        stationId: '',
        origin: 'Addis Ababa',
        destination: 'Adama',
        routeName: 'Addis–Adama',
        stops: 1,
        officialFareEtb: 400,
        isActive: true,
        lastUpdatedAt: '2026-12-22T09:15:00.000Z',
        updatedByName: 'Mekdes Hailu',
      },
      {
        id: 'rte-ada-shs',
        stationId: '',
        origin: 'Adama',
        destination: 'Shashemene',
        routeName: 'Adama–Shashemene',
        stops: 2,
        officialFareEtb: 320,
        isActive: true,
        lastUpdatedAt: '2026-12-21T07:45:00.000Z',
        updatedByName: 'Girma Tadesse',
      },
    ],
  };
}

export const store = createSeedStore();

/** The starting fares go to the first station that asks in their departure city. */
export function stationTariffs(station: { id: string; city: string }): RouteTariffEntity[] {
  for (const tariff of store.tariffs) {
    if (!tariff.stationId && tariff.origin === station.city) tariff.stationId = station.id;
  }
  return store.tariffs.filter((tariff) => tariff.stationId === station.id);
}

export function resetStoreForTests(): void {
  store.tariffs = createSeedStore().tariffs;
}

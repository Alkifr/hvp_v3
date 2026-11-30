type AdmissionClient = {
  hangarStandAircraftType: {
    findMany: (args: {
      where: { standId: string };
      select: { aircraftTypeId: true };
    }) => Promise<Array<{ aircraftTypeId: string }>>;
  };
};

/** Пустой список типов на месте означает «любой борт». Ограниченное место без типа борта не принимается. */
export function standAllowsAircraftType(allowedAircraftTypeIds: string[], aircraftTypeId: string | null | undefined): boolean {
  if (allowedAircraftTypeIds.length === 0) return true;
  return Boolean(aircraftTypeId && allowedAircraftTypeIds.includes(aircraftTypeId));
}

export async function assertStandAllowsAircraft(
  tx: AdmissionClient,
  standId: string,
  aircraftTypeId: string | null | undefined
) {
  const links = await tx.hangarStandAircraftType.findMany({
    where: { standId },
    select: { aircraftTypeId: true }
  });
  if (standAllowsAircraftType(links.map((link) => link.aircraftTypeId), aircraftTypeId)) return;
  throw new Error("Место не разрешено для типа ВС этого события");
}

// Service memory is mounted by the shared proxy, not the ordinary Marketplace MCP array.
// The ACP session separately checks that the on-disk route still matches this mount.
export function specialistMemoryAccess(
  bundle: { specialistServiceOnly?: boolean; specialistSharedMemorySpace?: string; specialistPersonalSpaceId?: string },
  proxy?: { mcpServers: object; groupSafeReadOnlyNmemMounted: boolean; specialistWritableMemorySpace?: string } | null,
) {
  const granted = bundle.specialistServiceOnly === true && bundle.specialistSharedMemorySpace === 'shared-all'
    && !!proxy && Object.hasOwn(proxy.mcpServers, 'nowledge-mem');
  const writableNmem = granted && !!proxy.specialistWritableMemorySpace
    && bundle.specialistPersonalSpaceId === proxy.specialistWritableMemorySpace;
  return { readOnlyNmem: writableNmem || (granted && proxy.groupSafeReadOnlyNmemMounted), writableNmem };
}

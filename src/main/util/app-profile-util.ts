export interface IAppProfile {
  apiDiscoveryFileName: string
  userDataPath: string
}

export const appProfileUtil = {
  // The single-instance lock and the settings live under userData, so unpackaged
  // runs need their own paths to run beside an installed release.
  resolve(params: { isPackaged: boolean; userDataPath: string }): IAppProfile {
    const { isPackaged, userDataPath } = params

    if (isPackaged) {
      return { apiDiscoveryFileName: 'api.json', userDataPath }
    }

    return { apiDiscoveryFileName: 'api-dev.json', userDataPath: `${userDataPath}-dev` }
  },
}

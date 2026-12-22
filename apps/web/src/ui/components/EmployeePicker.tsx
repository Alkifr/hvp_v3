import { useMemo } from "react";

import { employeeSearchHaystack } from "../../lib/smartSearch";
import { userVisibleName } from "../../lib/userName";
import { MultiSelectDropdown } from "./MultiSelectDropdown";

export type EmployeePickerUser = {
  id: string;
  email: string;
  displayName?: string | null;
  lastName?: string | null;
  firstName?: string | null;
};

export function EmployeePicker(props: {
  users: EmployeePickerUser[];
  value: string[];
  onChange: (ids: string[]) => void;
  placeholder?: string;
  width?: number;
}) {
  const options = useMemo(
    () =>
      props.users.map((user) => ({
        id: user.id,
        label: userVisibleName(user),
        description: user.email,
        searchText: employeeSearchHaystack(user)
      })),
    [props.users]
  );

  return (
    <MultiSelectDropdown
      options={options}
      value={props.value}
      onChange={props.onChange}
      placeholder={props.placeholder ?? "Все сотрудники"}
      collapseAllLabel="Все сотрудники"
      selectedLabelMode="labels"
      searchable
      smartSearch
      searchPlaceholder="Фамилия, имя или email"
      width={props.width ?? 280}
      maxHeight={280}
      portal
    />
  );
}

export function EmployeeActivityToolbar(props: {
  title: string;
  hint?: string;
  users: EmployeePickerUser[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  return (
    <div className="adminActivityToolbar">
      <div className="adminActivityToolbarActions">
        <label className="adminActivityEmployeePick">
          <span>Сотрудники</span>
          <EmployeePicker users={props.users} value={props.value} onChange={props.onChange} />
        </label>
        <button
          type="button"
          className="adminFilterReset"
          disabled={props.value.length === 0}
          onClick={() => props.onChange([])}
        >
          Сбросить
        </button>
      </div>
      <div className="adminListTitle">
        <strong>{props.title}</strong>
        {props.hint ? <span className="muted adminHint">{props.hint}</span> : null}
      </div>
    </div>
  );
}

export function birthdayDate(birthday, year) {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const day = birthday.month === 2 && birthday.day === 29 && !leap ? 28 : birthday.day;
  return String(year).padStart(4, '0') + '-' + String(birthday.month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}

export function birthdayOccurrence(birthday, year) {
  if (birthday.year && year < birthday.year) return null;
  const date = birthdayDate(birthday, year);
  const age = birthday.year ? year - birthday.year : null;
  return {
    id: birthday.id + '-' + year, birthdayId: birthday.id, kind: 'birthday',
    date, endDate: date, age, title: birthday.name + '’s birthday' + (age ? ' · ' + age : ''),
    people: ['family'], notes: birthday.notes, updatedAt: birthday.updatedAt
  };
}

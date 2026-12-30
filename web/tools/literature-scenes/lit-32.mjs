// lit-32. The cloud crystal summary shows «Документы изменены у вас: 300» with «Отправить»,
// «Документы новее в кристалле: 12» with «Обновить» and «Документы, нужно посмотреть: 3», above the same rows of
// records.
export default ({ shot, team }) => ({
  async "lit32-summary"(page) {
    const { expand } = await team.summary(page);
    await expand();
    await shot(page, "lit32-summary");
  },
});
